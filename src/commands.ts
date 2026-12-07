/**
 * Credentialless participant requests are converted into classified acts here.
 * No request supplies an API method, token, or installation object. Frozen item
 * and operation routes take precedence over aliases. The CLI checks the window
 * binding; this service checks every address again before preparing an effect.
 */
import { randomUUID } from "node:crypto";
import { acts, type Act } from "./acts.js";
import {
  object,
  string,
  requireThat,
  name,
  slackId,
  timestamp,
  limits,
  type Intent,
  type Json,
  type Operation,
  type Route,
  type Item,
  Refusal,
} from "./model.js";
import { Store } from "./store.js";
import { Operations } from "./operations.js";
import { Slack, classify } from "./slack.js";
import { inputs, destination } from "./files.js";
export interface Request {
  command: string;
  resident?: string;
  engine?: string;
  operation?: string;
  item?: string;
  args: Record<string, unknown>;
}
export function request(value: unknown): Request {
  const data = object(value);
  requireThat(
    Object.keys(data).every((key) =>
      ["command", "resident", "engine", "operation", "item", "args"].includes(
        key,
      ),
    ),
    "invalid_request",
  );
  requireThat(
    typeof data.command === "string" && data.command.length < 64,
    "invalid_command",
  );
  for (const key of ["resident", "engine", "operation", "item"])
    if (data[key] !== undefined) name(string(data[key]));
  return {
    command: data.command,
    resident: data.resident as string | undefined,
    engine: data.engine as string | undefined,
    operation: data.operation as string | undefined,
    item: data.item as string | undefined,
    args: object(data.args),
  };
}
export class Commands {
  constructor(
    readonly store: Store,
    private operations: Operations,
    private slack: Slack,
  ) {}
  private route(req: Request): { route: Route; item?: Item } {
    requireThat(req.resident, "resident_required");
    const item = req.item ? this.store.item(req.item) : undefined;
    const op = req.operation
      ? this.store.operation(req.resident, req.operation)
      : undefined;
    return {
      route: this.store.select(
        req.resident,
        req.engine,
        item?.route ?? op?.intent.route,
      ),
      item,
    };
  }
  async prepare(req: Request): Promise<Operation> {
    const { route, item } = this.route(req);
    const a = req.args;
    const channel = item?.channel ?? string(a.channel);
    const ts = item?.ts ?? string(a.message);
    let action = req.command;
    const args: Record<string, Json> = {};
    const allowed: Record<string, string[]> = {
      say: ["channel", "thread", "text"],
      reply: ["text", "interim"],
      update: ["channel", "message", "text"],
      delete: ["channel", "message"],
      react: ["channel", "message", "emoji"],
      unreact: ["channel", "message", "emoji"],
      pin: ["channel", "message"],
      unpin: ["channel", "message"],
      bookmark: ["channel", "title", "link"],
      unbookmark: ["channel", "bookmark"],
      join: ["channel"],
      leave: ["channel"],
      "open-dm": ["user"],
      dm: ["user", "text"],
      share: ["channel", "thread", "file"],
      upload: ["channel", "thread", "files"],
      fetch: ["file", "output"],
    };
    requireThat(
      allowed[action] &&
        Object.keys(a).every((key) => allowed[action]!.includes(key)),
      "unsupported_command_or_argument",
    );
    if (
      action === "say" ||
      action === "reply" ||
      action === "update" ||
      action === "dm"
    ) {
      const text = string(a.text);
      requireThat(
        text.length &&
          Buffer.byteLength(text) <= limits.textBytes &&
          !text.includes("\0"),
        "invalid_message_body",
      );
      args.text = text;
    }
    if (action === "reply") {
      requireThat(item, "item_required");
      args.thread_ts = item.root;
      action = "say";
    } else if (["say", "share", "upload"].includes(action) && a.thread)
      args.thread_ts = timestamp(string(a.thread));
    if (
      [
        "say",
        "update",
        "delete",
        "react",
        "unreact",
        "pin",
        "unpin",
        "join",
        "leave",
        "share",
        "upload",
      ].includes(action)
    )
      args.channel = slackId(channel);
    if (["update", "delete"].includes(action)) args.ts = timestamp(ts);
    if (["react", "unreact", "pin", "unpin"].includes(action))
      args.timestamp = timestamp(ts);
    if (action === "react" || action === "unreact") {
      requireThat(
        /^[a-zA-Z0-9_+-]{1,100}$/.test(string(a.emoji)),
        "invalid_emoji",
      );
      args.name = string(a.emoji);
    }
    if (action === "bookmark" || action === "unbookmark")
      args.channel_id = slackId(channel);
    if (action === "bookmark") {
      requireThat(
        string(a.title).length > 0 && string(a.title).length <= 255,
        "invalid_bookmark_title",
      );
      let url: URL;
      try {
        url = new URL(string(a.link));
      } catch {
        throw new Refusal("invalid_bookmark_link");
      }
      requireThat(
        ["http:", "https:"].includes(url.protocol),
        "invalid_bookmark_link",
      );
      args.title = string(a.title);
      args.link = url.href;
      args.type = "link";
    }
    if (action === "unbookmark") args.bookmark_id = slackId(string(a.bookmark));
    if (action === "open-dm") {
      args.users = slackId(string(a.user));
      args.return_im = true;
    }
    if (action === "dm") args.user = slackId(string(a.user));
    if (action === "share" || action === "fetch")
      args.file = slackId(string(a.file));
    if (action === "fetch") {
      const existing = req.operation
        ? this.store.operation(route.resident, req.operation)
        : undefined;
      try {
        args.output = existing
          ? string(a.output)
          : destination(string(a.output));
      } catch (error) {
        throw error instanceof Refusal
          ? error
          : new Refusal("destination_not_available");
      }
    }
    if (action === "upload") {
      requireThat(
        Array.isArray(a.files) &&
          a.files.every((file) => typeof file === "string"),
        "files_required",
      );
      try {
        args.files = (await inputs(a.files as string[])) as unknown as Json;
      } catch (error) {
        throw error instanceof Refusal
          ? error
          : new Refusal("input_not_readable");
      }
    }
    const intent: Intent = {
      route: route.id,
      action,
      args,
      item: item?.id ?? null,
      terminal: req.command === "reply" && a.interim !== true,
    };
    return this.operations.prepare(
      route.resident,
      req.operation ?? randomUUID(),
      intent,
    );
  }
  submit(op: Operation): Promise<Operation> {
    return this.operations.submit(op.resident, op.key);
  }
  async inspect(req: Request): Promise<unknown> {
    requireThat(req.resident, "resident_required");
    if (req.command === "pending") {
      const offset = Number(req.args.cursor ?? 0),
        count = Math.min(100, Math.max(1, Number(req.args.limit) || 20));
      requireThat(
        Number.isSafeInteger(offset) && offset >= 0,
        "invalid_cursor",
      );
      const route = req.engine
        ? this.store.select(req.resident, req.engine).id
        : null;
      const items = this.store
        .items(req.resident)
        .filter(
          (item) => item.status === "open" && (!route || item.route === route),
        );
      const operations = this.store
        .operations(req.resident)
        .filter(
          (op) =>
            !["confirmed", "rejected"].includes(op.state) &&
            (!route || op.intent.route === route),
        );
      return {
        items: items.slice(offset, offset + count),
        operations: operations.slice(offset, offset + count),
        next_cursor:
          Math.max(items.length, operations.length) > offset + count
            ? String(offset + count)
            : null,
      };
    }
    if (req.command === "receipt") {
      requireThat(req.operation, "operation_required");
      const op = this.store.operation(req.resident, req.operation);
      if (op) this.store.select(req.resident, req.engine, op.intent.route);
      return (
        op ?? {
          resident: req.resident,
          key: req.operation,
          state: "unresolved",
          reason: "record-absent-does-not-prove-non-submission",
        }
      );
    }
    const { route, item } = this.route(req);
    const a = req.args;
    if (req.command === "pass") {
      requireThat(item, "item_required");
      return this.store.dispose(item.id, "passed", Date.now());
    }
    if (req.command === "follow" || req.command === "unfollow") {
      requireThat(
        Object.keys(a).every((key) => ["channel", "thread"].includes(key)),
        "unsupported_command_or_argument",
      );
      const channel = slackId(string(a.channel));
      // Only omission selects a channel. Malformed thread input must never
      // silently widen a subscription to all messages in that channel.
      const thread = Object.hasOwn(a, "thread")
        ? timestamp(string(a.thread))
        : "";
      this.store.follow(route.id, channel, thread, req.command === "follow");
      return {
        route: route.id,
        followed: req.command === "follow",
        scope: thread ? "thread" : "channel",
        channel,
        thread: thread || null,
      };
    }
    let action = req.command as Act;
    const args: Record<string, unknown> = {
      limit: Math.min(100, Math.max(1, Number(a.limit) || 50)),
    };
    if (a.cursor) {
      requireThat(string(a.cursor).length <= 2048, "invalid_cursor");
      args.cursor = string(a.cursor);
    }
    if (action === "where")
      args.types = "public_channel,private_channel,im,mpim";
    else if (action === "read") {
      args.channel = slackId(item?.channel ?? string(a.channel));
      args.include_all_metadata = true;
      if (a.thread || item) {
        action = "replies";
        args.ts = timestamp(item?.root ?? string(a.thread));
      }
    } else if (action === "who") {
      if (a.channel) {
        action = "members";
        args.channel = slackId(string(a.channel));
      }
    } else if (action === "file-info") args.file = slackId(string(a.file));
    else if (action === "pins" || action === "bookmarks")
      args[action === "bookmarks" ? "channel_id" : "channel"] = slackId(
        string(a.channel),
      );
    else requireThat(false, "unsupported_capability");
    requireThat(
      action in acts && !acts[action].mutation,
      "unsupported_capability",
    );
    try {
      return {
        route: route.id,
        data: await this.slack.call(route, action, args),
      };
    } catch (error) {
      return { route: route.id, error: classify(error) };
    }
  }
}
export const mutations = new Set([
  "say",
  "reply",
  "update",
  "delete",
  "react",
  "unreact",
  "pin",
  "unpin",
  "bookmark",
  "unbookmark",
  "join",
  "leave",
  "open-dm",
  "dm",
  "share",
  "upload",
  "fetch",
]);
