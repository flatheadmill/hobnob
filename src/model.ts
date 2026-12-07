/**
 * A route is an address, not the current value of an alias. Items and operations
 * keep its ID for their entire lives. Connection ownership is coarser: one app
 * owns its sockets even when an enterprise installation reaches several teams.
 *
 * Read store.ts for durable state transitions, intake.ts for commit-before-ack,
 * and operations.ts for the gap between remote acceptance and a local receipt.
 * Tokens deliberately have no place in these persisted domain types.
 */
import { createHash } from "node:crypto";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type ObjectValue = { [key: string]: unknown };
export function object(value: unknown): ObjectValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectValue)
    : {};
}
export function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export class Refusal extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export class StorageFailure extends Error {
  constructor(cause: unknown) {
    super("operational-store-failed", { cause });
  }
}
export function requireThat(
  condition: unknown,
  code: string,
): asserts condition {
  if (!condition) throw new Refusal(code);
}
export function name(value: string): string {
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value), "invalid_name");
  return value;
}
export function slackId(value: string): string {
  requireThat(/^[A-Z][A-Z0-9]{1,63}$/.test(value), "invalid_slack_id");
  return value;
}
export function timestamp(value: string): string {
  requireThat(/^\d{1,16}\.\d{1,9}$/.test(value), "invalid_timestamp");
  return value;
}

export interface Route {
  id: string;
  resident: string;
  app: string;
  team: string;
  enterprise: string | null;
  enterpriseInstall: boolean;
  installationTeam: string | null;
  botUser: string;
  bot: string;
}
export interface Resident {
  slug: string;
  address: string;
  sender: string;
  lineage: string;
  hold: { reason: string; at: number } | null;
}
export interface Binding {
  resident: string;
  engine: string;
  route: string;
  enabled: boolean;
}
export interface Source {
  // Optional for snapshots written before visibility was retained.
  channelVisibility?: "public" | "private" | "unknown";
  author: string;
  bot: string | null;
  app: string | null;
  text: string;
  omittedBytes: number;
  files: { id: string; name: string; type: string; size: number | null }[];
  omittedFiles: number;
  actions: { id: string; value: string }[];
  provenance: "live" | "recovered-current";
}
export interface Item {
  id: string;
  key: string;
  route: string;
  channel: string;
  ts: string;
  root: string;
  revision: string;
  kind: "mention" | "dm" | "followup" | "channel" | "interaction";
  eventId: string | null;
  source: Source | null;
  created: number;
  status: "open" | "disposed";
  disposition: string | null;
  delivery:
    | "pending"
    | "delivering"
    | "delivered"
    | "unknown"
    | "rejected"
    | "suppressed";
  deliveryAddress?: string;
  deliveryReason?: string;
  deliveries: number;
  nextDelivery: number;
  gap: string | null;
}
export interface Intent {
  route: string;
  action: string;
  args: Record<string, Json>;
  item: string | null;
  terminal: boolean;
}
export type Outcome =
  "known-not-submitted" | "submitting" | "confirmed" | "rejected" | "unknown";
export interface Operation {
  key: string;
  resident: string;
  intent: Intent;
  fingerprint: string;
  state: Outcome;
  receipt: Record<string, Json> | null;
  reason: string | null;
  created: number;
  updated: number;
  retryAfter: number;
}
export interface Fact {
  id: string;
  owner: "hobnob";
  kind: string;
  subject: string;
  revision: string;
  at: number;
  details: Record<string, Json>;
}
export const limits = {
  textBytes: 16 * 1024,
  files: 16,
  bodyCount: 10_000,
  bodyDays: 7,
  tombstoneDays: 30,
  followDays: 7,
  botPerHour: 3,
  queuePerEngine: 128,
  deliveryBatch: 8,
  deliveryTimeoutMs: 10_000,
  frameBytes: 256 * 1024,
  maxEngines: 64,
} as const;

export function boundedText(
  text: string,
  max = limits.textBytes,
): { text: string; omittedBytes: number } {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return { text, omittedBytes: 0 };
  // Back up to a UTF-8 boundary; never invent a replacement character in source.
  let end = max;
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return {
    text: bytes.subarray(0, end).toString("utf8"),
    omittedBytes: bytes.length - end,
  };
}
