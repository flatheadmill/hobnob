/**
 * There is no atomic transaction spanning SQLite and Slack. Before submission,
 * the caller can discover a durable intention. Once submitting is committed,
 * absence of a receipt means unknown, not failed. Only affirmative rejection or
 * exact positive evidence can close that gap. Retrying the same key consults
 * this record instead of blindly resending a social act.
 *
 * The transport enforces a finite request deadline and returns classified
 * evidence, never a raw SDK exception. Its
 * retry policy must be disabled; 429 is known-not-submitted with Retry-After,
 * while internal_error/fatal_error and incomplete success bodies are unknown.
 */
import {
  digest,
  object,
  string,
  requireThat,
  type Intent,
  type Json,
  type Operation,
  type Route,
  StorageFailure,
} from "./model.js";
import { Store } from "./store.js";

export type RemoteResult =
  | { kind: "confirmed"; receipt: Record<string, Json> }
  | { kind: "rejected"; reason: string }
  | { kind: "unknown"; reason: string; evidence?: Record<string, Json> }
  | { kind: "rate-limited"; seconds: number }
  | {
      kind: "known-not-submitted";
      reason: string;
      evidence?: Record<string, Json>;
    };
export interface Transport {
  perform(route: Route, operation: Operation): Promise<RemoteResult>;
}

export class Operations {
  constructor(
    private store: Store,
    private transport: Transport,
    private now: () => number = Date.now,
  ) {}
  prepare(resident: string, key: string, intent: Intent): Operation {
    return this.store.prepare(resident, key, intent, this.now());
  }
  async submit(resident: string, key: string): Promise<Operation> {
    const previous = this.store.operation(resident, key);
    requireThat(previous, "unknown_operation");
    const op = this.store.beginSubmission(resident, key, this.now());
    if (!op) return this.store.operation(resident, key)!;
    let result: RemoteResult;
    try {
      result = await this.transport.perform(
        this.store.route(op.intent.route),
        op,
      );
    } catch (error) {
      if (error instanceof StorageFailure) throw error;
      // A transport implementation can reject unexpectedly. Never serialize its
      // exception: SDK errors may contain authorization headers or request data.
      result = { kind: "unknown", reason: "transport-interrupted" };
    }
    const now = this.now();
    if (result.kind === "confirmed")
      return this.store.finish(
        resident,
        key,
        "confirmed",
        result.receipt,
        null,
        now,
      );
    if (result.kind === "rate-limited")
      return this.store.finish(
        resident,
        key,
        "known-not-submitted",
        null,
        "rate-limited",
        now,
        now + Math.max(1, Math.min(86_400, result.seconds)) * 1000,
      );
    return this.store.finish(
      resident,
      key,
      result.kind,
      result.kind === "unknown" || result.kind === "known-not-submitted"
        ? (result.evidence ?? null)
        : null,
      result.reason,
      now,
    );
  }
  observe(route: Route, event: Record<string, unknown>): void {
    const metadata = object(event.metadata);
    const payload = object(metadata.event_payload);
    if (
      metadata.event_type !== "hobnob_operation" ||
      payload.route !== route.id ||
      event.user !== route.botUser ||
      event.app_id !== route.app
    )
      return;
    const op = this.store
      .operations(route.resident)
      .find(
        (value) => digest([value.resident, value.key]) === payload.operation,
      );
    if (
      !op ||
      !["submitting", "unknown"].includes(op.state) ||
      !["say", "dm", "share"].includes(op.intent.action) ||
      op.intent.route !== route.id ||
      (op.intent.args.channel ?? op.receipt?.channel) !== event.channel ||
      String(op.intent.args.thread_ts ?? "") !== string(event.thread_ts) ||
      !/^\d+\.\d+$/.test(string(event.ts))
    )
      return;
    this.store.finish(
      route.resident,
      op.key,
      "confirmed",
      {
        channel: string(event.channel),
        ts: string(event.ts),
        app: route.app,
        author: route.botUser,
        renderedTextDiffers: op.intent.args.text !== event.text,
      },
      null,
      this.now(),
    );
  }
}
