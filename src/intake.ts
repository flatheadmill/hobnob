/**
 * Incoming events travel normalize -> durable decision -> captured ack. Muster
 * is intentionally absent from this path. A failed ack can repeat the envelope;
 * the semantic key, including route and source revision, recovers the same item.
 * A failed commit must propagate to the connection handler without acking.
 *
 * App mentions and message subscriptions can describe the same message. Their
 * event IDs and event types differ, so neither is the deduplication key. History
 * recovery has no event ID at all. Immutable source fields define the revision.
 */
import { Store } from "./store.js";
import {
  boundedText,
  digest,
  limits,
  object,
  requireThat,
  slackId,
  string,
  timestamp,
  type Item,
  type Route,
  type Source,
} from "./model.js";

function sourceOf(event: Record<string, unknown>, recovered: boolean): Source {
  const files = Array.isArray(event.files) ? event.files : [];
  const profile = object(event.bot_profile);
  return {
    channelVisibility:
      event.channel_type === "channel"
        ? "public"
        : event.channel_type === "group"
          ? "private"
          : "unknown",
    author: string(event.user),
    bot: string(event.bot_id) || string(profile.id) || null,
    app: string(event.app_id) || string(profile.app_id) || null,
    ...boundedText(string(event.text)),
    files: files.slice(0, limits.files).map((value) => {
      const file = object(value);
      return {
        id: string(file.id).slice(0, 64),
        name: boundedText(string(file.name), 512).text,
        type: string(file.mimetype).slice(0, 128),
        size:
          typeof file.size === "number" && file.size >= 0 ? file.size : null,
      };
    }),
    omittedFiles: Math.max(0, files.length - limits.files),
    actions: [],
    provenance: recovered ? "recovered-current" : "live",
  };
}

export function installationMatches(
  route: Route,
  body: Record<string, unknown>,
): boolean {
  if (string(body.api_app_id) !== route.app) return false;
  const targetTeam = string(body.context_team_id) || string(body.team_id);
  if (targetTeam !== route.team) return false;
  const authorizations = Array.isArray(body.authorizations)
    ? body.authorizations
    : [];
  return authorizations.some((value) => {
    const auth = object(value);
    return (
      auth.is_bot === true &&
      auth.user_id === route.botUser &&
      auth.is_enterprise_install === route.enterpriseInstall &&
      (string(auth.enterprise_id) || null) === route.enterprise &&
      (string(auth.team_id) || null) === route.installationTeam
    );
  });
}

export class Intake {
  constructor(
    private store: Store,
    private now: () => number = Date.now,
    private observeOwn?: (route: Route, event: Record<string, unknown>) => void,
  ) {}

  async receive(
    route: Route,
    payload: unknown,
    ack: () => Promise<unknown>,
    recovered = false,
  ): Promise<Item | null> {
    const body = object(payload);
    const interaction = body.type === "block_actions";
    if (!recovered) {
      const matched = interaction
        ? body.api_app_id === route.app &&
          object(body.team).id === route.team &&
          body.is_enterprise_install === route.enterpriseInstall &&
          (string(object(body.enterprise).id) || null) === route.enterprise
        : installationMatches(route, body);
      requireThat(matched, "installation_mismatch");
    }
    const event = recovered
      ? object(body.event)
      : interaction
        ? this.interactionEvent(body)
        : object(body.event);
    const channel = string(event.channel);
    const now = this.now();
    if (event.subtype === "message_deleted") {
      this.store.invalidate(
        route.id,
        slackId(channel),
        timestamp(string(event.deleted_ts)),
        now,
      );
      await ack();
      return null;
    }
    const message =
      event.subtype === "message_changed"
        ? {
            ...object(event.message),
            channel,
            channel_type: event.channel_type,
          }
        : event;
    let item: Item | null = null;
    let eligible = () => false;
    let automated = false;
    if (
      ["message", "app_mention", "interaction"].includes(string(event.type)) &&
      channel &&
      message.ts
    ) {
      const ts = timestamp(string(message.ts));
      const root = timestamp(string(message.thread_ts) || ts);
      slackId(channel);
      const source = sourceOf(message, recovered);
      if (interaction)
        source.actions = (Array.isArray(body.actions) ? body.actions : [])
          .slice(0, 16)
          .map((value) => {
            const action = object(value);
            return {
              id: boundedText(string(action.action_id), 256).text,
              value: boundedText(string(action.value), 2048).text,
            };
          });
      const verified = this.store.verifiedRoutes();
      const own = verified.some(
        (other) =>
          other.resident === route.resident &&
          (source.app === other.app ||
            source.bot === other.bot ||
            (other.team === route.team && source.author === other.botUser)),
      );
      if (own) this.observeOwn?.(route, message);
      const mention =
        string(message.text).includes(`<@${route.botUser}>`) ||
        event.type === "app_mention";
      automated =
        !!source.bot ||
        !!source.app ||
        !!message.bot_profile ||
        message.subtype === "bot_message" ||
        source.author === "USLACKBOT" ||
        !source.author ||
        // Slack may omit bot metadata. A bot user we have verified in this
        // workspace is still automation; unverified declarations are not proof.
        verified.some(
          (other) =>
            other.team === route.team && source.author === other.botUser,
        );
      // Ambient subscriptions admit ordinary authored messages, not channel
      // lifecycle notices. Unknown authors/subtypes fail quiet. Explicit address
      // paths keep their existing behavior (and automated traffic budget).
      const human =
        !automated &&
        (message.subtype === undefined ||
          (typeof message.subtype === "string" &&
            ["", "thread_broadcast", "file_share", "me_message"].includes(
              message.subtype,
            )));
      // A human addresses every participating resident in an MPIM. Other bots'
      // replies/edits still need explicit address; treating them as DMs would
      // turn an ordinary group conversation into a resident-to-resident loop.
      const dm =
        message.channel_type === "im" ||
        channel.startsWith("D") ||
        (message.channel_type === "mpim" && human);
      // Hash the complete source before bounding the stored snapshot. Two edits
      // differing only in omitted bytes must not become indistinguishable. File
      // thumbnails, URLs and share annotations can change without a source edit;
      // only attachment IDs and Slack's edit timestamp define that revision.
      const revision = digest([
        string(message.text),
        (Array.isArray(message.files) ? message.files : [])
          .map((file) => string(object(file).id))
          .sort(),
        string(object(message.edited).ts),
        interaction
          ? [body.trigger_id, body.actions, object(body.user).id]
          : null,
      ]);
      const kind = interaction
        ? "interaction"
        : dm
          ? "dm"
          : mention
            ? "mention"
            : "followup";
      item = {
        id: this.store.newId(),
        key: digest([route.id, channel, ts, revision]),
        route: route.id,
        channel,
        ts,
        root,
        revision,
        kind,
        eventId: string(body.event_id) || null,
        source,
        created: now,
        status: "open",
        disposition: null,
        delivery: "pending",
        deliveries: 0,
        nextDelivery: now,
        gap: null,
      };
      eligible = () => {
        if (own || !this.store.attends(route.id, channel)) return false;
        if (interaction || mention || dm) return true;
        // Read subscription policy and assign the attention reason inside the
        // acceptance transaction. Duplicate items keep their original reason.
        const scope = human
          ? this.store.followScope(route.id, channel, root, now, ts)
          : null;
        if (scope === "channel") item!.kind = "channel";
        return scope !== null;
      };
    }
    const accepted = this.store.accept(item, eligible, automated, now);
    await ack();
    return accepted;
  }
  private interactionEvent(
    body: Record<string, unknown>,
  ): Record<string, unknown> {
    const container = object(body.container);
    const message = object(body.message);
    requireThat(
      container.type === "message" &&
        container.channel_id &&
        container.message_ts,
      "unsupported_interaction_destination",
    );
    return {
      ...message,
      type: "interaction",
      channel: container.channel_id,
      ts: container.message_ts,
      user: object(body.user).id,
      // The actor clicked a message that may have been posted by our own bot.
      // Its author/profile/subtype do not describe the interaction's actor.
      bot_id: null,
      app_id: null,
      bot_profile: null,
      subtype: undefined,
    };
  }
}

/** Source lines are quoted external input; IDs and response address are emitted
 * separately from them. JSON encoding keeps names/actions from forging headers. */
export function documentFor(route: Route, item: Item): string {
  const source = item.source;
  const header = [
    "Hobnob — external Slack document",
    `Resident: ${route.resident} · Route: ${route.id}`,
    `Workspace: ${route.team} · App: ${route.app} · Installation: ${route.installationTeam ?? route.enterprise}`,
    `Channel: ${item.channel} · Message: ${item.ts} · Thread: ${item.root}`,
    `Channel visibility: ${source?.channelVisibility ?? "unknown"}`,
    `Item: ${item.id} · Revision: ${item.revision} · Kind: ${item.kind}`,
    `Slack event: ${item.eventId ?? "unavailable (history has no event ID)"}`,
    `Author: ${JSON.stringify(source?.author ?? null)} · Name/standing/shared-room: unknown`,
    `Author bot/app: ${JSON.stringify([source?.bot ?? null, source?.app ?? null])}`,
    "Permalink: unavailable; use the exact channel/message address above",
    `Source revision: ${source?.provenance ?? "unavailable"} · Delivery: ${item.deliveries > 1 ? "possible repeat of this item" : "first attempt"}`,
    `Files: ${JSON.stringify(source?.files ?? [])} · Omitted files: ${source?.omittedFiles ?? 0}`,
    `Actions: ${JSON.stringify(source?.actions ?? [])}`,
    `Coverage: ${item.gap ?? (source?.omittedBytes ? `${source.omittedBytes} UTF-8 bytes omitted; read current source by address` : "accepted text complete")}`,
    "",
    "--- Slack message (quoted) ---",
  ];
  header.push(
    ...(source?.text ?? "[source unavailable]")
      .split("\n")
      .map((line) => `> ${line}`),
  );
  header.push(
    "--- End Slack source ---",
    "",
    `Respond: hobnob reply --item ${item.id} --operation <new-key>`,
    "Use --interim to keep the item open; reading this document does not dispose it.",
  );
  return header.join("\n");
}
