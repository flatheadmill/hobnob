/**
 * Pinned @slack/web-api 8.6.0: makeRequest aborts a 429 immediately when
 * rejectRateLimitedCalls is true; retryConfig.retries=0 forbids automatic retries
 * of social mutations. Raw error objects and SDK logger arguments are never
 * forwarded because they can contain credentials, source bodies or upload URLs.
 * The public methods below return only classified evidence.
 */
import {
  WebClient,
  WebAPIPlatformError,
  WebAPIRateLimitedError,
  LogLevel,
  type WebClientOptions,
} from "@slack/web-api";
import { acts, type Act } from "./acts.js";
import {
  digest,
  object,
  string,
  type Json,
  type Operation,
  type Route,
  Refusal,
  StorageFailure,
} from "./model.js";
import type { RemoteResult, Transport } from "./operations.js";

export const quietLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  setLevel() {},
  setName() {},
  getLevel: () => LogLevel.ERROR,
};
export function webClient(
  token: string,
  options: WebClientOptions = {},
): WebClient {
  return new WebClient(token, {
    ...options,
    retryConfig: { retries: 0 },
    rejectRateLimitedCalls: true,
    timeout: 15_000,
    maxRequestConcurrency: 4,
    allowAbsoluteUrls: false,
    logger: quietLogger,
  });
}
// Only known, affirmative refusal codes establish rejection. New/unknown server
// errors are conservative unknown outcomes. internal_error/fatal_error explicitly
// allow partial success and therefore never belong here.
const rejection = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "account_inactive",
  "missing_scope",
  "channel_not_found",
  "not_in_channel",
  "is_archived",
  "msg_too_long",
  "no_text",
  "invalid_arguments",
  "invalid_arg_name",
  "invalid_charset",
  "invalid_form_data",
  "invalid_json",
  "user_not_found",
  "message_not_found",
  "cant_update_message",
  "cant_delete_message",
  "restricted_action",
  "access_denied",
  "not_allowed_token_type",
  "not_allowed",
  "invalid_name",
  "file_not_found",
  "bookmark_not_found",
]);
export function classify(error: unknown): RemoteResult {
  if (error instanceof StorageFailure) throw error;
  if (error instanceof Refusal && error.code === "engine_not_ready")
    return { kind: "known-not-submitted", reason: error.code };
  if (error instanceof WebAPIRateLimitedError)
    return { kind: "rate-limited", seconds: error.retryAfter };
  if (error instanceof WebAPIPlatformError && rejection.has(error.data.error))
    return { kind: "rejected", reason: error.data.error };
  return { kind: "unknown", reason: "remote-outcome-unknown" };
}
// Only fixed public Slack codes enter status; SDK exception objects can contain
// credentials. Revocation is configuration evidence, not a network retry label.
export function authenticationFailure(error: unknown): string | null {
  return error instanceof WebAPIPlatformError &&
    [
      "invalid_auth",
      "token_revoked",
      "not_authed",
      "account_inactive",
      "not_allowed_token_type",
      "team_disabled",
      "user_removed_from_team",
    ].includes(error.data.error)
    ? `slack:${error.data.error}`
    : null;
}
export interface SlackClient {
  apiCall(method: string, args?: Record<string, unknown>): Promise<unknown>;
}
export class Slack implements Transport {
  private clients = new Map<string, SlackClient>();
  private downloads = new Map<string, (url: string) => Promise<Response>>();
  private limitedUntil = new Map<string, number>();
  constructor(
    private now: () => number = Date.now,
    private checkpoint?: (
      op: Operation,
      evidence: Record<string, Json>,
    ) => void,
    private ownMessage?: (route: Route, channel: string, ts: string) => boolean,
  ) {}
  add(
    route: Route,
    client: SlackClient,
    download?: (url: string) => Promise<Response>,
  ): void {
    this.clients.set(route.id, client);
    if (download) this.downloads.set(route.id, download);
  }
  remove(route: Route): void {
    this.clients.delete(route.id);
    this.downloads.delete(route.id);
  }
  async download(route: Route, url: string): Promise<Response> {
    const fetch = this.downloads.get(route.id);
    if (!fetch) throw new Refusal("engine_not_ready");
    return fetch(url);
  }
  private domain(route: Route, method: string): string {
    return `${route.app}/${route.team}/${method}`;
  }
  async call(
    route: Route,
    act: Act,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const client = this.clients.get(route.id);
    if (!client) throw new Refusal("engine_not_ready");
    const method = acts[act].method;
    const domain = this.domain(route, method);
    const channelDomain =
      method === "chat.postMessage" ? `${domain}/${args.channel}` : "";
    const until = Math.max(
      this.limitedUntil.get(domain) ?? 0,
      this.limitedUntil.get(channelDomain) ?? 0,
    );
    if (until > this.now())
      throw new WebAPIRateLimitedError(Math.ceil((until - this.now()) / 1000));
    try {
      if (channelDomain)
        this.limitedUntil.set(channelDomain, this.now() + 1000);
      const result = object(
        await client.apiCall(method, { ...args, team_id: route.team }),
      );
      if (result.ok !== true)
        throw new WebAPIPlatformError({
          ok: false,
          error: string(result.error) || "incomplete-response",
        });
      return result;
    } catch (error) {
      if (error instanceof WebAPIRateLimitedError)
        this.limitedUntil.set(domain, this.now() + error.retryAfter * 1000);
      throw error;
    }
  }
  async perform(route: Route, op: Operation): Promise<RemoteResult> {
    if (!this.clients.has(route.id))
      return { kind: "known-not-submitted", reason: "engine_not_ready" };
    let action = op.intent.action as Act;
    const compound = op.intent.action === "dm" || op.intent.action === "share";
    const args: Record<string, unknown> = { ...op.intent.args };
    if (compound) {
      try {
        if (op.intent.action === "dm") {
          const opened =
            op.receipt?.phase === "dm-opened"
              ? { channel: { id: op.receipt.channel } }
              : await this.call(route, "open-dm", {
                  users: args.user,
                  return_im: true,
                });
          const channel = string(object(opened.channel).id);
          if (!/^D[A-Z0-9]+$/.test(channel))
            return {
              kind: "known-not-submitted",
              reason: "dm-address-unknown",
            };
          this.checkpoint?.(op, { phase: "dm-opened", channel });
          delete args.user;
          args.channel = channel;
        } else {
          const info = object(
            (await this.call(route, "file-info", { file: args.file })).file,
          );
          const link = new URL(string(info.permalink));
          if (
            info.id !== args.file ||
            link.protocol !== "https:" ||
            !link.hostname.endsWith(".slack.com")
          )
            return { kind: "rejected", reason: "file-link-unverified" };
          delete args.file;
          args.text = link.href;
        }
        action = "say";
      } catch (error) {
        const result = classify(error);
        return result.kind === "unknown"
          ? { kind: "known-not-submitted", reason: "message-not-submitted" }
          : result;
      }
    }
    if (!(action in acts) || !acts[action].mutation)
      return { kind: "rejected", reason: "unsupported_capability" };
    // Slack itself checks authorship too. Check it here so own-message commands
    // never become a broader moderation surface if a token's authority changes.
    if (
      (action === "update" || action === "delete") &&
      !this.ownMessage?.(route, string(args.channel), string(args.ts))
    ) {
      try {
        const response = await this.call(route, "read", {
          channel: args.channel,
          oldest: args.ts,
          latest: args.ts,
          inclusive: true,
          limit: 1,
        });
        const message = object(
          Array.isArray(response.messages) ? response.messages[0] : null,
        );
        if (message.ts !== args.ts || message.user !== route.botUser)
          return { kind: "rejected", reason: "not_own_message" };
      } catch (error) {
        const result = classify(error);
        return result.kind === "unknown"
          ? { kind: "known-not-submitted", reason: "ownership_not_verified" }
          : result;
      }
    }
    if (action === "say")
      args.metadata = {
        event_type: "hobnob_operation",
        event_payload: {
          operation: digest([op.resident, op.key]),
          route: route.id,
        },
      };
    try {
      const response = await this.call(route, action, args);
      const receipt: Record<string, Json> = {
        app: route.app,
        author: route.botUser,
      };
      if (["say", "update", "delete"].includes(action)) {
        if (
          response.channel !== args.channel ||
          !/^\d+\.\d+$/.test(string(response.ts)) ||
          (action !== "say" && response.ts !== args.ts)
        )
          return { kind: "unknown", reason: "incomplete-response" };
        receipt.channel = string(response.channel);
        receipt.ts = string(response.ts);
      } else if (action === "bookmark") {
        if (!string(object(response.bookmark).id))
          return { kind: "unknown", reason: "incomplete-response" };
        receipt.bookmark = string(object(response.bookmark).id);
        receipt.channel = String(args.channel_id);
      } else if (action === "open-dm" || action === "join") {
        if (!string(object(response.channel).id))
          return { kind: "unknown", reason: "incomplete-response" };
        receipt.channel = string(object(response.channel).id);
      } else {
        if (typeof args.channel === "string") receipt.channel = args.channel;
        if (typeof args.channel_id === "string")
          receipt.channel = args.channel_id;
        if (typeof args.bookmark_id === "string")
          receipt.bookmark = args.bookmark_id;
        if (typeof args.timestamp === "string") receipt.ts = args.timestamp;
        receipt.method = acts[action].method;
      }
      return { kind: "confirmed", receipt };
    } catch (error) {
      const already =
        error instanceof WebAPIPlatformError &&
        ((action === "react" && error.data.error === "already_reacted") ||
          (action === "unreact" && error.data.error === "no_reaction") ||
          (action === "pin" && error.data.error === "already_pinned") ||
          (action === "unpin" && error.data.error === "not_pinned"));
      if (already)
        return {
          kind: "confirmed",
          receipt: {
            channel: String(args.channel),
            ts: String(args.timestamp),
            already: true,
          },
        };
      return classify(error);
    }
  }
}
