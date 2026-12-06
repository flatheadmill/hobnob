/** Muster may have written an inbox document before reporting an error. Only a
 * recognized address refusal before delivery is terminal rejection. Everything
 * else is unknown and may repeat the same item identity after the backoff. */
import { spawn } from "node:child_process";
import { Store } from "./store.js";
import { documentFor } from "./intake.js";
import { limits } from "./model.js";
export type DeliveryResult = {
  state: "delivered" | "unknown" | "rejected";
  reason?: string;
};
export type SendDocument = (
  address: string,
  sender: string,
  document: string,
) => Promise<DeliveryResult>;
export const sendDocument: SendDocument = (address, sender, document) =>
  new Promise((resolve) => {
    // An allowlist, not deleting today's two token names from a broad environment.
    const env = Object.fromEntries(
      ["HOME", "PATH", "TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME"].flatMap(
        (key) => (process.env[key] ? [[key, process.env[key]!]] : []),
      ),
    );
    const child = spawn(
      "muster",
      ["messages", "send", "--slug", address, "--from", sender],
      { env, stdio: ["pipe", "ignore", "pipe"] },
    );
    let stderr = "",
      timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, limits.deliveryTimeoutMs);
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(0, 8192);
    });
    child.stdin.on("error", () => {});
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ state: "rejected", reason: "muster-not-started" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut) resolve({ state: "delivered" });
      else if (!timedOut && /^.*fatal: retired address[^\n]*\n?$/.test(stderr))
        resolve({ state: "rejected", reason: "retired-address" });
      else
        resolve({
          state: "unknown",
          reason: timedOut ? "muster-timeout" : "muster-outcome-unknown",
        });
    });
    child.stdin.end(document);
  });
export class Delivery {
  private busy = new Set<string>();
  constructor(
    private store: Store,
    private send: SendDocument = sendDocument,
  ) {}
  async tick(now = Date.now()): Promise<void> {
    await Promise.all(
      this.store.residents().map(async (person) => {
        if (this.busy.has(person.slug)) return;
        this.busy.add(person.slug);
        try {
          const batch = this.store.beginDelivery(person.slug, now);
          if (!batch) return;
          const document = batch.items
            .map((item) => documentFor(this.store.route(item.route), item))
            .join("\n\n===== Next Hobnob item =====\n\n");
          let outcome: DeliveryResult;
          try {
            outcome = await this.send(batch.address, batch.sender, document);
          } catch {
            outcome = { state: "unknown", reason: "muster-outcome-unknown" };
          }
          this.store.finishDelivery(
            batch.items.map((item) => ({
              id: item.id,
              attempt: item.deliveries,
            })),
            outcome.state,
            outcome.reason,
          );
        } finally {
          this.busy.delete(person.slug);
        }
      }),
    );
  }
}
