/**
 * An observational projection to Easement's existing log/write grammar. send()
 * only means queued on this socket: Easement's sink may shed records, so marking
 * an attempt is never a receipt for the artifact or for the log itself. A crash
 * can repeat the stable fact ID. The SQLite fact remains operational truth.
 */
import { Store } from "./store.js";
import { object, string, type Fact } from "./model.js";
export function observation(store: Store, fact: Fact): unknown {
  const route = fact.details.route
    ? store.route(string(fact.details.route))
    : null;
  const receipt = object(fact.details.receipt);
  const what =
    fact.kind === "publication"
      ? receipt.path
        ? "store"
        : ["say", "dm", "share", "upload"].includes(string(fact.details.action))
          ? "publish"
          : string(fact.details.action)
      : ((
          {
            accepted: "accept",
            disposition: "dispose",
            "service-start": "start",
            "service-stop": "stop",
            "service-failure": "fail",
          } as Record<string, string>
        )[fact.kind] ?? fact.kind);
  return {
    who:
      route?.resident ??
      (["hold", "reopen"].includes(fact.kind) ? fact.subject : "daemon"),
    what,
    where:
      receipt.path ??
      (route ? `slack://${route.team}/${string(receipt.channel)}` : "hobnob"),
    how: receipt.path
      ? "verified-staging/no-clobber-link"
      : "durable-operation",
    with: {
      fact_id: fact.id,
      owner: fact.owner,
      kind: fact.kind,
      subject: fact.subject,
      revision: fact.revision,
      occurred_at: fact.at,
      ...fact.details,
    },
  };
}
export interface LogSocket {
  readyState: number;
  bufferedAmount: number;
  addEventListener(name: string, listener: () => void): void;
  send(value: string): void;
  close(): void;
}
export class Ledger {
  readonly status = {
    connected: false,
    lastAttempt: null as number | null,
    failure: null as string | null,
  };
  private socket?: LogSocket;
  private retryAt = 0;
  private heartbeatAt = 0;
  constructor(
    private store: Store,
    private url: string,
    private socketFactory: (url: string) => LogSocket = (url) =>
      new WebSocket(url),
  ) {}
  tick(now = Date.now()): void {
    if (!this.socket && now >= this.retryAt) {
      this.retryAt = now + 5000;
      try {
        const socket = this.socketFactory(this.url);
        this.socket = socket;
        socket.addEventListener("open", () => {
          if (this.socket !== socket) return;
          try {
            socket.send(
              JSON.stringify({
                what: "socket",
                why: "connect",
                who: "hobnob",
                where: "localhost",
                tools: [],
              }),
            );
            this.status.connected = true;
            this.status.failure = null;
          } catch {
            this.status.failure = "log-connection-unavailable";
          }
        });
        const disconnected = () => {
          if (this.socket !== socket) return;
          this.socket = undefined;
          this.status.connected = false;
          this.status.failure = "log-connection-unavailable";
          try {
            socket.close();
          } catch {
            /* observational only */
          }
        };
        socket.addEventListener("close", disconnected);
        socket.addEventListener("error", disconnected);
      } catch {
        this.status.failure = "log-connection-unavailable";
      }
    }
    const socket = this.socket;
    if (!socket || socket.readyState !== 1 || socket.bufferedAmount > 64 * 1024)
      return;
    const sent: string[] = [];
    for (const fact of this.store.unobserved()) {
      if (socket.bufferedAmount > 64 * 1024) break;
      try {
        socket.send(
          JSON.stringify({
            what: "log",
            why: "write",
            whom: "hobnob",
            with: observation(this.store, fact),
          }),
        );
        sent.push(fact.id);
      } catch {
        break;
      }
    }
    if (sent.length) {
      this.store.observed(sent);
      this.status.lastAttempt = now;
    }
    if (now - this.heartbeatAt >= 30_000) {
      try {
        socket.send(JSON.stringify({ what: "socket", why: "heartbeat" }));
        this.heartbeatAt = now;
      } catch {
        /* observational only */
      }
    }
  }
  close(): void {
    this.socket?.close();
    this.socket = undefined;
    this.status.connected = false;
  }
}
