/**
 * Bounded recovery covers visible channel/DM roots and known followed threads.
 * It cannot discover an unmentioned reply in an arbitrary old thread, nor prove
 * the absence of edits, deletions or retention loss. Every page carries that
 * coverage limit in status. Recovered source is current revision, never a claim
 * to have retained the original text during downtime.
 */
import { Store } from "./store.js";
import { Intake } from "./intake.js";
import { Slack } from "./slack.js";
import { object, string, type Route, StorageFailure } from "./model.js";
export interface Coverage {
  route: string;
  channels: number;
  pages: number;
  complete: boolean;
  gap: string;
}
export class Recovery {
  readonly coverage: Coverage[] = [];
  private stopping = false;
  stop(): void {
    this.stopping = true;
  }
  constructor(
    private store: Store,
    private intake: Intake,
    private slack: Slack,
  ) {}
  async sweep(route: Route, now = Date.now()): Promise<void> {
    const report: Coverage = {
      route: route.id,
      channels: 0,
      pages: 0,
      complete: false,
      gap: "bounded-seven-day roots and known threads; unknown old-thread replies, deletions, edits and retention are not complete",
    };
    const prior = this.coverage.findIndex((value) => value.route === route.id);
    if (prior < 0) this.coverage.push(report);
    else this.coverage[prior] = report;
    try {
      const listing = await this.slack.call(route, "where", {
        types: "public_channel,private_channel,im,mpim",
        limit: 100,
      });
      const channels = Array.isArray(listing.channels)
        ? listing.channels
            .map(object)
            .filter((c) => c.is_member || c.is_im || c.is_mpim)
            .slice(0, 100)
        : [];
      let more = !!object(listing.response_metadata).next_cursor;
      for (const channel of channels) {
        const id = string(channel.id);
        if (!id) continue;
        report.channels++;
        const threads = [
          "",
          ...this.store
            .follows()
            .filter(
              (f) =>
                f.route === route.id &&
                f.channel === id &&
                f.root &&
                (f.until === null ||
                  f.until >= now ||
                  this.store
                    .items(route.resident)
                    .some(
                      (i) =>
                        i.route === route.id &&
                        i.channel === id &&
                        i.root === f.root &&
                        i.status === "open",
                    )),
            )
            .map((f) => f.root)
            .sort((a, b) => Number(b) - Number(a)),
        ];
        if (threads.length > 33) {
          more = true;
          if (!report.gap.includes("followed-thread budget exceeded"))
            report.gap += "; followed-thread budget exceeded";
        }
        for (const root of threads.slice(0, 33)) {
          let cursor = "";
          const oldest =
            this.store.cursor(route.id, id, root) ??
            String((now - 7 * 86_400_000) / 1000);
          let latest = oldest;
          // Fixed budgets prevent restart from becoming an unbounded Slack crawl.
          for (let page = 0; page < 4 && report.pages < 128; page++) {
            if (this.stopping) {
              report.gap += "; stopped before coverage completed";
              return;
            }
            const response = await this.slack.call(
              route,
              root ? "replies" : "read",
              {
                channel: id,
                ...(root ? { ts: root } : {}),
                oldest,
                inclusive: true,
                limit: 100,
                include_all_metadata: true,
                ...(cursor ? { cursor } : {}),
              },
            );
            report.pages++;
            const messages = Array.isArray(response.messages)
              ? response.messages.map(object)
              : [];
            for (const message of messages) {
              await this.intake.receive(
                route,
                {
                  event: {
                    ...message,
                    type: "message",
                    channel: id,
                    // Conversation IDs and a missing is_private flag are not
                    // visibility evidence. DMs are neither public nor private
                    // channels for this source-context label.
                    channel_type: channel.is_im
                      ? "im"
                      : channel.is_mpim
                        ? "mpim"
                        : channel.is_private === true
                          ? "group"
                          : channel.is_private === false
                            ? "channel"
                            : "",
                  },
                },
                async () => {},
                true,
              );
              if (Number(message.ts) > Number(latest))
                latest = string(message.ts);
            }
            cursor = string(object(response.response_metadata).next_cursor);
            // Advancing after a partial descending page would skip its older
            // tail forever. Only a complete bounded address sweep moves cursor.
            if (!cursor) {
              this.store.setCursor(route.id, id, root, latest);
              break;
            }
            more = true;
          }
        }
      }
      report.complete = !more && report.pages < 128;
    } catch (error) {
      if (
        error instanceof StorageFailure ||
        object(error).code === "ERR_SQLITE_ERROR"
      )
        throw error;
      report.gap += "; sweep interrupted or permission/rate/network failure";
    }
  }
}
