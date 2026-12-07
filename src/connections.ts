/**
 * @slack/socket-mode 3.2.0 emits connected without the hello body. This tiny
 * override validates the raw hello before the SDK declares readiness, then
 * delegates socket lifecycle and captured acknowledgments to the pinned SDK.
 * Only slack_event is an ingestion listener: registering typed message listeners
 * as well would process one envelope twice. EventEmitter does not await us.
 */
import { SocketModeClient } from "@slack/socket-mode";
import type { SlackWebSocket } from "@slack/socket-mode/dist/src/SlackWebSocket.js";
import {
  quietLogger,
  webClient,
  type SlackClient,
  Slack,
  authenticationFailure,
} from "./slack.js";
import { type Credential } from "./credentials.js";
import { Store } from "./store.js";
import { Intake, installationMatches } from "./intake.js";
import { Scheduler } from "./scheduler.js";
import { object, Refusal, StorageFailure, type Route } from "./model.js";

export class VerifiedSocket extends SocketModeClient {
  constructor(
    readonly app: string,
    token: string,
    private hello: (count: number) => void,
    private failed: (reason: string) => void,
  ) {
    super({
      appToken: token,
      logger: quietLogger,
      clientOptions: {
        timeout: 15_000,
      },
    });
  }
  override async start(): ReturnType<SocketModeClient["start"]> {
    // The pinned SDK rethrows from an async EventEmitter close listener after
    // exhausting safe connection retries. Contain that rejection per app, and
    // let Connections schedule the next attempt. No social mutation uses this.
    try {
      return await super.start();
    } catch (error) {
      this.failed(authenticationFailure(error) ?? "connection-start-failed");
      return { ok: false };
    }
  }
  protected override async onWebSocketMessage(
    data: string | ArrayBuffer,
    binary: boolean,
    socket?: SlackWebSocket,
  ): Promise<void> {
    try {
      const text =
        typeof data === "string" ? data : new TextDecoder().decode(data);
      if (text.length > 1024 * 1024) {
        this.failed("oversized-envelope");
        return;
      }
      const value = object(JSON.parse(text));
      if (value.type === "hello") {
        if (object(value.connection_info).app_id !== this.app) {
          this.failed("application-token-mismatch");
          void this.disconnect().catch(() => this.failed("disconnect-failed"));
          return;
        }
        this.hello(Number(value.num_connections) || 1);
      }
      await super.onWebSocketMessage(data, binary, socket);
    } catch {
      this.failed("socket-handler-failed");
    }
  }
}
export interface SocketClient {
  on(event: string, handler: (...args: unknown[]) => void): unknown;
  start(): Promise<unknown>;
  disconnect(): Promise<void>;
}
export interface EngineState {
  route: string;
  engine: string;
  resident: string;
  admitted: boolean;
  verifiedAt: number | null;
  status: string;
  lastAccepted: number | null;
  failure: string | null;
  readyEpoch?: number;
}
export interface AppState {
  app: string;
  resident: string;
  status: string;
  connections: number;
  warning: string | null;
}
export interface ConnectionFactories {
  web(token: string): SlackClient;
  socket(
    app: string,
    token: string,
    hello: (count: number) => void,
    failed: (reason: string) => void,
  ): SocketClient;
}
export class Connections {
  readonly engines: EngineState[] = [];
  readonly apps: AppState[] = [];
  private sockets: SocketClient[] = [];
  private scheduler = new Scheduler(8, 128);
  private stopping = false;
  private retries: (() => Promise<void>)[] = [];
  private timer?: NodeJS.Timeout;
  async retry(): Promise<void> {
    await Promise.all(this.retries.map((run) => run()));
  }
  constructor(
    private store: Store,
    private slack: Slack,
    private intake: Intake,
    private fatal: () => void,
    private factories: ConnectionFactories = {
      web: (token) => webClient(token),
      socket: (app, token, hello, failed) =>
        new VerifiedSocket(app, token, hello, failed),
    },
  ) {}
  async start(credentials: Credential[]): Promise<void> {
    const groups = new Map<
      string,
      {
        route: Route;
        credential: Credential;
        state: EngineState;
        client: SlackClient;
        verified: boolean;
        nextVerification: number;
      }[]
    >();
    for (const binding of this.store.bindings()) {
      const route = this.store.route(binding.route);
      const found = credentials.find(
        (c) => c.resident === binding.resident && c.engine === binding.engine,
      );
      const state: EngineState = {
        ...binding,
        admitted: !!found,
        verifiedAt: null,
        status: !binding.enabled
          ? "disabled"
          : !found
            ? "not-admitted"
            : "verifying",
        lastAccepted: null,
        failure: null,
      };
      this.engines.push(state);
      if (!binding.enabled || !found) continue;
      const group = groups.get(route.app) ?? [];
      group.push({
        route,
        credential: found,
        state,
        client: this.factories.web(found.botToken),
        verified: false,
        nextVerification: 0,
      });
      groups.set(route.app, group);
    }
    await Promise.all(
      [...groups].map(async ([app, group]) => {
        const appState: AppState = {
          app,
          resident: group[0]!.route.resident,
          status: "verifying",
          connections: 0,
          warning: null,
        };
        this.apps.push(appState);
        const disable = (reason: string) => {
          appState.status = "failed";
          appState.warning = reason;
          for (const entry of group) {
            entry.state.status = "disabled";
            entry.state.failure = reason;
            this.slack.remove(entry.route);
          }
        };
        if (
          group.some(
            (e) => e.credential.appToken !== group[0]!.credential.appToken,
          )
        ) {
          disable("conflicting-app-credentials");
          return;
        }
        let connected = false,
          starting = false,
          managed = false,
          permanent = false,
          nextStart = 0;
        const ready = (entry: (typeof group)[number]) => {
          if (!connected || !entry.verified || permanent || this.stopping)
            return;
          try {
            this.store.verifyRoute(entry.route.id);
          } catch {
            this.fatal();
            return;
          }
          entry.state.status = "ready";
          entry.state.verifiedAt = Date.now();
          entry.state.readyEpoch = (entry.state.readyEpoch ?? 0) + 1;
          entry.state.failure = null;
          this.slack.add(entry.route, entry.client, (url) => {
            const address = new URL(url);
            if (
              address.protocol !== "https:" ||
              address.hostname !== "files.slack.com" ||
              address.username ||
              address.password ||
              address.port
            )
              throw new Refusal("untrusted_file_host");
            return fetch(url, {
              headers: { Authorization: `Bearer ${entry.credential.botToken}` },
              redirect: "error",
              signal: AbortSignal.timeout(300_000),
            });
          });
        };
        const verify = async (entry: (typeof group)[number]) => {
          if (
            this.stopping ||
            entry.verified ||
            entry.state.status === "disabled" ||
            entry.nextVerification > Date.now()
          )
            return;
          entry.nextVerification = Date.now() + 30_000;
          try {
            const auth = object(
              await entry.client.apiCall("auth.test", {
                team_id: entry.route.team,
              }),
            );
            const bot = object(
              object(
                await entry.client.apiCall("bots.info", {
                  bot: entry.route.bot,
                  team_id: entry.route.team,
                }),
              ).bot,
            );
            if (
              auth.ok !== true ||
              auth.team_id !== entry.route.team ||
              auth.user_id !== entry.route.botUser ||
              auth.bot_id !== entry.route.bot ||
              bot.id !== entry.route.bot ||
              bot.app_id !== app ||
              bot.user_id !== entry.route.botUser
            )
              throw new Refusal("bot_identity_mismatch");
            entry.verified = true;
            entry.state.status = "awaiting-app-hello";
            ready(entry);
          } catch (error) {
            entry.state.status =
              error instanceof Refusal || authenticationFailure(error)
                ? "disabled"
                : "verification-retry";
            entry.state.failure =
              authenticationFailure(error) ??
              (error instanceof Refusal
                ? error.code
                : "bot-verification-failed");
          }
        };
        await Promise.all(group.map(verify));
        const socket = this.factories.socket(
          app,
          group[0]!.credential.appToken,
          (count) => {
            if (this.stopping) return;
            connected = true;
            appState.status = "connected";
            appState.connections = count;
            appState.warning =
              count > 2 ? "unexpected-remote-connection-count" : null;
            for (const entry of group) ready(entry);
          },
          (reason) => {
            connected = false;
            managed = false;
            permanent =
              reason === "application-token-mismatch" ||
              reason.startsWith("slack:");
            appState.status = permanent ? "failed" : "retrying";
            appState.warning = reason;
            nextStart = Date.now() + 5000;
            for (const entry of group) {
              if (entry.state.status !== "disabled")
                entry.state.status = permanent ? "disabled" : "disconnected";
              this.slack.remove(entry.route);
            }
          },
        );
        this.sockets.push(socket);
        for (const state of ["disconnected", "reconnecting", "connecting"])
          socket.on(state, () => {
            connected = false;
            appState.status = state;
            for (const entry of group)
              if (entry.state.status !== "disabled") {
                entry.state.status = "disconnected";
                this.slack.remove(entry.route);
              }
          });
        socket.on("slack_event", (value) => {
          const envelope = object(value),
            body = object(envelope.body);
          if (typeof envelope.ack !== "function") return;
          const ack = envelope.ack as () => Promise<unknown>;
          const entries = group.filter((e) =>
            body.type === "block_actions"
              ? body.api_app_id === app && object(body.team).id === e.route.team
              : installationMatches(e.route, body),
          );
          const missing = this.engines.some(
            (e) =>
              e.status === "not-admitted" &&
              (body.type === "block_actions"
                ? body.api_app_id === app &&
                  object(body.team).id === this.store.route(e.route).team
                : installationMatches(this.store.route(e.route), body)),
          );
          if (
            this.stopping ||
            missing ||
            entries.some((e) => e.state.status !== "ready")
          ) {
            appState.warning = "matching-installation-not-ready";
            return; // Mutable readiness cannot justify an irreversible ack-and-drop.
          }
          if (!entries.length) {
            // Immutable route/config refusal is quiet and cannot be fixed by a
            // redelivery of these bytes. It never becomes an accepted obligation.
            appState.warning = "unroutable-envelope";
            void ack().catch(() => {
              appState.warning = "ack-failed";
            });
            return;
          }
          // Several installation visibilities may legitimately share an envelope.
          // Acknowledge once, only after every selected route commits its decision.
          void Promise.all(
            entries.map((entry) =>
              this.scheduler.submit(entry.route.id, async () => {
                try {
                  const item = await this.intake.receive(
                    entry.route,
                    body,
                    async () => {},
                  );
                  if (item) entry.state.lastAccepted = Date.now();
                } catch (error) {
                  if (
                    error instanceof Refusal &&
                    [
                      "invalid_slack_id",
                      "invalid_timestamp",
                      "unsupported_interaction_destination",
                      "installation_mismatch",
                    ].includes(error.code)
                  ) {
                    entry.state.failure = error.code;
                    return;
                  }
                  throw error;
                }
              }),
            ),
          )
            .then(() =>
              ack().catch(() => {
                appState.warning = "ack-failed";
              }),
            )
            .catch((error) => {
              if (error instanceof Refusal) {
                appState.warning = error.code;
                return;
              }
              // A disk/transaction fault is shared, not an isolated bad credential.
              if (
                error instanceof StorageFailure ||
                object(error).code === "ERR_SQLITE_ERROR"
              )
                this.fatal();
              else appState.warning = "intake-handler-failed";
            });
        });
        let checking = false;
        const retry = async () => {
          if (this.stopping || checking || permanent) return;
          checking = true;
          try {
            await Promise.all(group.map(verify));
            if (
              this.stopping ||
              connected ||
              starting ||
              managed ||
              Date.now() < nextStart
            )
              return;
            starting = true;
            managed = true;
            nextStart = Date.now() + 30_000;
            void socket
              .start()
              .catch(() => {
                managed = false;
                appState.status = "retrying";
                appState.warning = "connection-start-failed";
              })
              .finally(() => {
                starting = false;
              });
          } finally {
            checking = false;
          }
        };
        this.retries.push(retry);
        await retry();
      }),
    );
    this.timer = setInterval(() => {
      void this.retry().catch(this.fatal);
    }, 1000);
    this.timer.unref();
  }
  async stop(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    this.scheduler.stop();
    await Promise.allSettled(this.sockets.map((socket) => socket.disconnect()));
  }
}
