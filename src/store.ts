/**
 * Operational truth lives here, not in a logger. Each change and its material
 * fact commit together. A later observational projection can repeat a fact ID;
 * it cannot create another success assertion. Ordinary attempts and progress
 * have no facts. Network work never runs inside a transaction.
 *
 * WAL/FULL with fullfsync asks SQLite for durable commits, including macOS drive
 * cache flushes. This depends on the filesystem honoring those requests; use a
 * local disk, not a network/sync filesystem. Opening is deliberately read-only
 * with respect to recovery. Only the lifetime owner may call recover().
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  canonical,
  digest,
  limits,
  name,
  requireThat,
  slackId,
  timestamp,
  type Binding,
  type Fact,
  type Intent,
  type Item,
  type Json,
  type Operation,
  type Resident,
  type Route,
  StorageFailure,
  Refusal,
} from "./model.js";

export type FaultPoint = "before-commit" | "after-commit";
export interface Follow {
  route: string;
  channel: string;
  root: string; // Empty means the entire channel; otherwise an exact thread.
  until: number | null;
  // New explicit channel follows are prospective. Legacy rows without since
  // retain their original coverage; thread follows do not use this boundary.
  since?: number;
}
export class Store {
  private db: DatabaseSync;
  constructor(
    file: string,
    private fault?: (point: FaultPoint) => void,
  ) {
    if (file !== ":memory:")
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    requireThat(
      Number(this.db.prepare("PRAGMA user_version").get()!.user_version) <= 1,
      "unsupported_store_version",
    );
    if (file !== ":memory:") chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      PRAGMA fullfsync=ON; PRAGMA checkpoint_fullfsync=ON;
      PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS residents (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS routes (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS verified_routes (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS bindings (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, semantic TEXT UNIQUE NOT NULL, route TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS items_by_route ON items(route);
      CREATE INDEX IF NOT EXISTS item_bodies ON items((json_extract(data,'$.source') IS NOT NULL));
      CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, resident TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS follows (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS facts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS observation_attempts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS counters (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cursors (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shared_rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      PRAGMA user_version=1;`);
  }
  close(): void {
    this.db.close();
  }
  private read<T>(table: string, id: string): T | undefined {
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);
    return row ? (JSON.parse(row.data as string) as T) : undefined;
  }
  private all<T>(table: string, where = "", args: SQLInputValue[] = []): T[] {
    return this.db
      .prepare(`SELECT data FROM ${table} ${where}`)
      .all(...args)
      .map((row) => JSON.parse(row.data as string) as T);
  }
  private put(table: string, id: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO ${table}(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
      )
      .run(id, canonical(value));
  }
  private itemPut(item: Item): void {
    this.db
      .prepare(
        "INSERT INTO items(id,semantic,route,data) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(item.id, item.key, item.route, canonical(item));
  }
  private operationPut(op: Operation): void {
    this.db
      .prepare(
        "INSERT INTO operations(id,resident,data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .run(this.opId(op.resident, op.key), op.resident, canonical(op));
  }
  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    let committed = false;
    try {
      const result = work();
      this.fault?.("before-commit");
      this.db.exec("COMMIT");
      committed = true;
      this.fault?.("after-commit");
      return result;
    } catch (error) {
      if (!committed) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          /* SQLite may already have rolled back. */
        }
      }
      throw error instanceof Refusal || error instanceof StorageFailure
        ? error
        : new StorageFailure(error);
    }
  }
  private fact(
    kind: string,
    subject: string,
    revision: string,
    details: Record<string, Json>,
    at: number,
  ): void {
    const id = digest(["hobnob", kind, subject, revision]);
    const value: Fact = {
      id,
      owner: "hobnob",
      kind,
      subject,
      revision,
      details,
      at,
    };
    this.db
      .prepare("INSERT OR IGNORE INTO facts VALUES (?,?)")
      .run(id, canonical(value));
  }
  facts(): Fact[] {
    return this.all("facts");
  }
  unobserved(): Fact[] {
    return this.all(
      "facts",
      "WHERE NOT EXISTS (SELECT 1 FROM observation_attempts WHERE observation_attempts.id=facts.id) ORDER BY rowid LIMIT 50",
    );
  }
  observed(ids: string[]): void {
    this.transaction(() => {
      for (const id of ids) this.put("observation_attempts", id, true);
    });
  }
  residents(): Resident[] {
    return this.all("residents");
  }
  resident(slug: string): Resident {
    const value = this.read<Resident>("residents", slug);
    requireThat(value, "unknown_resident");
    return value;
  }
  routes(resident?: string): Route[] {
    return this.all<Route>("routes").filter(
      (route) => !resident || route.resident === resident,
    );
  }
  route(id: string): Route {
    const value = this.read<Route>("routes", id);
    requireThat(value, "unknown_route");
    return value;
  }
  bindings(resident?: string): Binding[] {
    return this.all<Binding>("bindings").filter(
      (binding) => !resident || binding.resident === resident,
    );
  }
  verifyRoute(id: string): void {
    this.route(id);
    this.transaction(() => this.put("verified_routes", id, true));
  }
  verifiedRoutes(resident?: string): Route[] {
    return this.routes(resident).filter((route) =>
      this.read<boolean>("verified_routes", route.id),
    );
  }
  register(
    resident: Omit<Resident, "hold">,
    engine: string,
    address: Omit<Route, "id" | "resident">,
  ): Route {
    for (const value of [
      resident.slug,
      resident.address,
      resident.sender,
      resident.lineage,
      engine,
    ])
      name(value);
    for (const value of [
      address.app,
      address.team,
      address.bot,
      address.botUser,
    ])
      slackId(value);
    if (address.enterprise) slackId(address.enterprise);
    if (address.installationTeam) slackId(address.installationTeam);
    requireThat(
      address.enterpriseInstall
        ? !!address.enterprise
        : address.installationTeam === address.team,
      "invalid_installation",
    );
    const route = {
      ...address,
      resident: resident.slug,
      id: digest([resident.slug, address]),
    };
    return this.transaction(() => {
      requireThat(
        this.routes().every(
          (r) => r.app !== route.app || r.resident === route.resident,
        ),
        "app_already_owned",
      );
      const aliases = this.bindings(resident.slug);
      requireThat(
        aliases.every(
          (b) => b.engine === engine || this.route(b.route).team !== route.team,
        ),
        "workspace_already_bound",
      );
      requireThat(
        this.bindings().length < limits.maxEngines ||
          aliases.some((b) => b.engine === engine),
        "engine_limit",
      );
      const old = this.read<Resident>("residents", resident.slug);
      // Rebinding an address or lineage never clears a hold. An operator must
      // select changed work through reopen(), even if every route was replaced.
      this.put("residents", resident.slug, {
        ...resident,
        hold: old?.hold ?? null,
      });
      this.db
        .prepare("INSERT OR IGNORE INTO routes VALUES (?,?)")
        .run(route.id, canonical(route));
      this.put("bindings", `${resident.slug}/${engine}`, {
        resident: resident.slug,
        engine,
        route: route.id,
        enabled: true,
      });
      return route;
    });
  }
  select(resident: string, engine?: string, frozenRoute?: string): Route {
    this.resident(resident);
    const bindings = this.bindings(resident);
    if (frozenRoute) {
      const route = this.route(frozenRoute);
      requireThat(route.resident === resident, "resident_mismatch");
      requireThat(
        !engine ||
          bindings.some((b) => b.engine === engine && b.route === route.id),
        "route_override_conflict",
      );
      return route;
    }
    const choices = engine
      ? bindings.filter((b) => b.engine === engine)
      : bindings;
    requireThat(
      choices.length === 1,
      choices.length ? "ambiguous_engine" : "unknown_engine",
    );
    return this.route(choices[0]!.route);
  }
  setEnabled(resident: string, engine: string, enabled: boolean): void {
    this.transaction(() => {
      const id = `${resident}/${engine}`;
      const value = this.read<Binding>("bindings", id);
      requireThat(value, "unknown_engine");
      this.put("bindings", id, { ...value, enabled });
    });
  }
  item(id: string): Item {
    const item = this.read<Item>("items", id);
    requireThat(item, "unknown_item");
    return item;
  }
  items(resident?: string): Item[] {
    const routes = new Set(this.routes(resident).map((route) => route.id));
    if (!routes.size) return [];
    return this.all<Item>(
      "items",
      `WHERE route IN (${[...routes].map(() => "?").join(",")})`,
      [...routes],
    );
  }
  following(
    route: string,
    channel: string,
    root: string,
    now: number,
  ): boolean {
    return this.followScope(route, channel, root, now) !== null;
  }
  followScope(
    route: string,
    channel: string,
    root: string,
    now: number,
    sourceTs?: string,
  ): "thread" | "channel" | null {
    for (const thread of [root, ""]) {
      const value = this.read<Follow>(
        "follows",
        digest([route, channel, thread]),
      );
      if (
        !!value &&
        (thread ||
          value.since === undefined ||
          (sourceTs === undefined ? now : Number(sourceTs) * 1000) >=
            value.since) &&
        (value.until === null ||
          value.until >= now ||
          (!!thread &&
            this.items(this.route(route).resident).some(
              (i) =>
                i.route === route &&
                i.channel === channel &&
                i.root === thread &&
                i.status === "open",
            )))
      )
        return thread ? "thread" : "channel";
    }
    return null;
  }
  follows(): Follow[] {
    return this.all("follows");
  }
  private followPut(
    route: string,
    channel: string,
    root: string,
    until: number | null,
  ): void {
    // Automatic follows are thread-only; never erase a channel's start boundary.
    timestamp(root);
    const id = digest([route, channel, root]);
    const old = this.read<Follow>("follows", id);
    this.put("follows", id, {
      route,
      channel,
      root,
      until: old?.until === null ? null : until,
    });
  }
  follow(
    route: string,
    channel: string,
    root: string,
    enabled: boolean,
    now = Date.now(),
  ): void {
    this.route(route);
    slackId(channel);
    if (root) timestamp(root);
    this.transaction(() => {
      const id = digest([route, channel, root]);
      if (enabled) {
        const previous = this.read<Follow>("follows", id);
        this.put("follows", id, {
          ...previous,
          route,
          channel,
          root,
          until: null,
          ...(!root && !previous ? { since: now } : {}),
        });
      } else this.db.prepare("DELETE FROM follows WHERE id=?").run(id);
    });
  }
  /** Even a duplicate/quiet decision commits before ack: mutable follow, budget
   * and hold state participate in the decision. Capacity failure leaves no ack. */
  accept(
    candidate: Item | null,
    qualifies: () => boolean,
    botBudget: boolean,
    now: number,
  ): Item | null {
    return this.transaction(() => {
      if (!candidate) return null;
      const old = this.all<Item>("items", "WHERE semantic=?", [
        candidate.key,
      ])[0];
      if (old) return old;
      if (!qualifies()) return null;
      if (botBudget) {
        const key = digest([
          candidate.route,
          candidate.channel,
          Math.floor(now / 3_600_000),
        ]);
        const count =
          this.read<{ count: number; hour: number }>("counters", key)?.count ??
          0;
        if (count >= limits.botPerHour) return null;
        this.put("counters", key, {
          count: count + 1,
          hour: Math.floor(now / 3_600_000),
        });
      }
      const bodyCount = Number(
        this.db
          .prepare(
            "SELECT count(*) AS n FROM items WHERE json_extract(data,'$.source') IS NOT NULL",
          )
          .get()!.n,
      );
      requireThat(bodyCount < limits.bodyCount, "intake_capacity");
      this.itemPut(candidate);
      this.followPut(
        candidate.route,
        candidate.channel,
        candidate.root,
        now + limits.followDays * 86_400_000,
      );
      this.fact(
        "accepted",
        candidate.id,
        candidate.revision,
        { route: candidate.route },
        now,
      );
      return candidate;
    });
  }
  private disposeInTransaction(item: Item, reason: string, now: number): void {
    if (item.status === "disposed") return;
    item.status = "disposed";
    item.disposition = reason;
    this.itemPut(item);
    this.fact(
      "disposition",
      item.id,
      item.revision,
      { reason, route: item.route },
      now,
    );
  }
  dispose(id: string, reason: string, now: number): Item {
    return this.transaction(() => {
      const item = this.item(id);
      this.disposeInTransaction(item, reason, now);
      return item;
    });
  }
  invalidate(route: string, channel: string, ts: string, now: number): void {
    this.transaction(() => {
      for (const item of this.all<Item>("items", "WHERE route=?", [route])) {
        if (item.channel === channel && item.ts === ts)
          this.disposeInTransaction(item, "source-deleted", now);
      }
    });
  }
  /** Dispatch intent precedes the child process. A crash can repeat this document
   * but not its item identity. Address changes are resolved here, not at intake. */
  beginDelivery(
    resident: string,
    now: number,
  ): { address: string; sender: string; items: Item[] } | null {
    return this.transaction(() => {
      const person = this.resident(resident);
      if (person.hold) return null;
      const items = this.items(resident)
        .filter(
          (item) =>
            item.status === "open" &&
            (item.delivery === "pending" || item.delivery === "unknown") &&
            item.nextDelivery <= now,
        )
        .slice(0, limits.deliveryBatch);
      if (!items.length) return null;
      for (const item of items) {
        item.delivery = "delivering";
        item.deliveryAddress = person.address;
        item.deliveries++;
        item.nextDelivery = now + 60_000;
        this.itemPut(item);
      }
      return { address: person.address, sender: person.sender, items };
    });
  }
  finishDelivery(
    tickets: { id: string; attempt: number }[],
    outcome: "delivered" | "unknown" | "rejected",
    reason?: string,
  ): void {
    this.transaction(() => {
      for (const ticket of tickets) {
        const item = this.item(ticket.id);
        // A changed-task release can replace a dispatch before its child exits.
        // The old child must not mark that selected new delivery as completed.
        if (
          item.delivery !== "delivering" ||
          item.deliveries !== ticket.attempt
        )
          continue;
        item.delivery = outcome;
        item.deliveryReason = reason;
        this.itemPut(item);
      }
    });
  }
  hold(
    lineage: string,
    reason: string,
    now: number,
  ): { resident: string; kind: "operation" | "delivery"; id: string }[] {
    requireThat(reason.trim() && reason.length <= 2048, "hold_reason_required");
    return this.transaction(() => {
      const people = this.residents().filter(
        (person) => person.lineage === lineage,
      );
      requireThat(people.length, "unknown_lineage");
      for (const person of people) {
        person.hold = { reason, at: now };
        this.put("residents", person.slug, person);
        this.fact("hold", person.slug, String(now), { lineage, reason }, now);
      }
      return people.flatMap((person) => [
        ...this.operations(person.slug)
          .filter((op) => op.state === "submitting")
          .map((op) => ({
            resident: person.slug,
            kind: "operation" as const,
            id: op.key,
          })),
        ...this.items(person.slug)
          .filter((item) => item.delivery === "delivering")
          .map((item) => ({
            resident: person.slug,
            kind: "delivery" as const,
            id: item.id,
          })),
      ]);
    });
  }
  reopen(
    lineage: string,
    reason: string,
    selected: string[],
    now: number,
  ): void {
    requireThat(
      reason.trim() && reason.length <= 2048,
      "changed_task_reason_required",
    );
    this.transaction(() => {
      const people = this.residents().filter(
        (person) => person.lineage === lineage,
      );
      requireThat(
        people.length && people.every((person) => person.hold),
        "lineage_not_held",
      );
      const slugs = new Set(people.map((person) => person.slug));
      requireThat(
        selected.every(
          (id) =>
            slugs.has(this.route(this.item(id).route).resident) &&
            this.item(id).status === "open",
        ),
        "invalid_reopen_selection",
      );
      for (const person of people) {
        for (const item of this.items(person.slug).filter(
          (item) => item.status === "open",
        )) {
          item.delivery = selected.includes(item.id) ? "pending" : "suppressed";
          item.nextDelivery = now;
          this.itemPut(item);
        }
        person.hold = null;
        this.put("residents", person.slug, person);
        this.fact(
          "reopen",
          person.slug,
          String(now),
          { reason, selected },
          now,
        );
      }
    });
  }
  private opId(resident: string, key: string): string {
    return `${resident}/${key}`;
  }
  operation(resident: string, key: string): Operation | undefined {
    return this.read("operations", this.opId(resident, key));
  }
  operations(resident: string): Operation[] {
    return this.all("operations", "WHERE resident=?", [resident]);
  }
  checkpoint(
    resident: string,
    key: string,
    evidence: Record<string, Json>,
    now: number,
  ): void {
    this.transaction(() => {
      const op = this.operation(resident, key);
      requireThat(op && op.state === "submitting", "operation_not_submitted");
      op.receipt = evidence;
      op.updated = now;
      this.operationPut(op);
    });
  }
  serviceEvent(
    generation: string,
    state: "start" | "stop" | "failure",
    now: number,
  ): void {
    this.transaction(() =>
      this.fact(`service-${state}`, generation, generation, {}, now),
    );
  }
  prepare(
    resident: string,
    key: string,
    intent: Intent,
    now: number,
  ): Operation {
    name(key);
    requireThat(
      this.route(intent.route).resident === resident,
      "resident_mismatch",
    );
    if (intent.item)
      requireThat(
        this.item(intent.item).route === intent.route,
        "item_route_mismatch",
      );
    const fingerprint = digest(intent);
    return this.transaction(() => {
      const old = this.operation(resident, key);
      if (old) {
        requireThat(old.fingerprint === fingerprint, "operation_conflict");
        return old;
      }
      requireThat(!this.resident(resident).hold, "lineage_held");
      const op: Operation = {
        resident,
        key,
        intent,
        fingerprint,
        state: "known-not-submitted",
        receipt: null,
        reason: null,
        created: now,
        updated: now,
        retryAfter: 0,
      };
      this.operationPut(op);
      return op;
    });
  }
  beginSubmission(
    resident: string,
    key: string,
    now: number,
  ): Operation | null {
    return this.transaction(() => {
      const op = this.operation(resident, key);
      requireThat(op, "unknown_operation");
      requireThat(!this.resident(resident).hold, "lineage_held");
      if (op.state !== "known-not-submitted" || op.retryAfter > now)
        return null;
      op.state = "submitting";
      op.updated = now;
      this.operationPut(op);
      return op;
    });
  }
  finish(
    resident: string,
    key: string,
    state: "confirmed" | "rejected" | "unknown" | "known-not-submitted",
    receipt: Record<string, Json> | null,
    reason: string | null,
    now: number,
    retryAfter = 0,
  ): Operation {
    return this.transaction(() => {
      const op = this.operation(resident, key);
      requireThat(op, "unknown_operation");
      // A matching echo may have won the race with the HTTP response. Neither a
      // later timeout nor another observer is allowed to erase that evidence.
      if (op.state === "confirmed" || op.state === "rejected") return op;
      requireThat(
        op.state === "submitting" || op.state === "unknown",
        "operation_not_submitted",
      );
      requireThat(
        op.state !== "unknown" || state === "confirmed" || state === "unknown",
        "unknown_cannot_be_retried",
      );
      if (state === "confirmed") requireThat(receipt, "receipt_required");
      if (receipt === null && state !== "confirmed") receipt = op.receipt;
      Object.assign(op, { state, receipt, reason, updated: now, retryAfter });
      this.operationPut(op);
      if (state === "confirmed") {
        this.fact(
          "publication",
          this.opId(resident, key),
          op.fingerprint,
          { route: op.intent.route, action: op.intent.action, receipt },
          now,
        );
        const channel = op.intent.args.channel ?? receipt?.channel;
        const root = receipt?.ts;
        if (
          typeof channel === "string" &&
          typeof root === "string" &&
          ["say", "dm", "share"].includes(op.intent.action)
        ) {
          this.followPut(
            op.intent.route,
            channel,
            String(op.intent.args.thread_ts ?? root),
            now + limits.followDays * 86_400_000,
          );
        }
        if (op.intent.item && op.intent.terminal)
          this.disposeInTransaction(
            this.item(op.intent.item),
            `reply:${key}`,
            now,
          );
      }
      return op;
    });
  }
  recover(now: number): void {
    this.transaction(() => {
      for (const op of this.all<Operation>("operations"))
        if (op.state === "submitting") {
          // Upload completion cannot be called before its durable checkpoint.
          // Earlier allocation/streaming may orphan private Slack allocations,
          // but cannot have shared a file. Preserve their IDs on a safe retry.
          op.state =
            op.intent.action === "upload" && op.receipt?.phase !== "completing"
              ? "known-not-submitted"
              : "unknown";
          op.reason = "owner-interrupted";
          op.updated = now;
          this.operationPut(op);
        }
      for (const item of this.all<Item>("items"))
        if (item.status === "open" && item.delivery === "delivering") {
          item.delivery = "unknown";
          item.nextDelivery = now;
          this.itemPut(item);
        }
    });
  }
  expire(now: number): void {
    this.transaction(() => {
      const referenced = new Set(
        this.db
          .prepare(
            "SELECT json_extract(data,'$.intent.item') AS item FROM operations",
          )
          .all()
          .map((row) => row.item),
      );
      // Bounded batches keep periodic retention from monopolizing the same
      // event loop that must acknowledge another application's envelopes.
      const candidates = this.all<Item>(
        "items",
        `WHERE
        (json_extract(data,'$.source') IS NOT NULL AND json_extract(data,'$.created') < ?) OR
        (json_extract(data,'$.status') = 'disposed' AND json_extract(data,'$.created') < ? AND
          NOT EXISTS (SELECT 1 FROM operations WHERE json_extract(operations.data,'$.intent.item') = items.id))
        LIMIT 100`,
        [
          now - limits.bodyDays * 86_400_000,
          now - limits.tombstoneDays * 86_400_000,
        ],
      );
      for (const item of candidates) {
        if (item.source && now - item.created > limits.bodyDays * 86_400_000) {
          item.source = null;
          item.gap =
            "source-expired; fetch returns current revision or unavailable";
          this.itemPut(item);
        }
        if (
          !referenced.has(item.id) &&
          item.status === "disposed" &&
          now - item.created > limits.tombstoneDays * 86_400_000
        ) {
          this.db.prepare("DELETE FROM items WHERE id=?").run(item.id);
        }
      }
      this.db
        .prepare("DELETE FROM counters WHERE json_extract(data,'$.hour') < ?")
        .run(Math.floor(now / 3_600_000) - 1);
    });
  }
  cursor(route: string, channel: string, root: string): string | undefined {
    return this.read("cursors", digest([route, channel, root]));
  }
  setCursor(route: string, channel: string, root: string, ts: string): void {
    this.transaction(() =>
      this.put("cursors", digest([route, channel, root]), ts),
    );
  }
  /** A shared-room nomination needs affirmative configuration of both routes;
   * no equality of channel names or timestamps is treated as such evidence. */
  nominateRoom(
    routes: { route: string; channel: string }[],
    attending: string,
    evidence: string,
  ): void {
    requireThat(
      routes.length >= 2 && evidence.trim(),
      "shared_room_evidence_required",
    );
    const resident = this.route(attending).resident;
    requireThat(
      routes.some((r) => r.route === attending) &&
        routes.every((r) => this.route(r.route).resident === resident),
      "shared_room_resident_mismatch",
    );
    this.transaction(() => {
      for (const route of routes)
        this.put("shared_rooms", digest(route), { attending, evidence });
    });
  }
  attends(route: string, channel: string): boolean {
    const room = this.read<{ attending: string }>(
      "shared_rooms",
      digest({ route, channel }),
    );
    return !room || room.attending === route;
  }
  newId(): string {
    return randomUUID();
  }
}
