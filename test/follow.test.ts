import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.js";
import { Intake, documentFor } from "../src/intake.js";
import { Commands } from "../src/commands.js";
import { Operations } from "../src/operations.js";
import { Delivery } from "../src/delivery.js";
import { Recovery } from "../src/recovery.js";
import { Slack } from "../src/slack.js";
import { digest, type Route } from "../src/model.js";

function register(
  store: Store,
  resident = "alpha",
  engine = "first",
  team = "T1",
  app = "A1",
  verified = true,
): Route {
  const route = store.register(
    {
      slug: resident,
      address: resident,
      sender: `${resident}-slack`,
      lineage: resident,
    },
    engine,
    {
      app,
      team,
      installationTeam: team,
      enterprise: null,
      enterpriseInstall: false,
      botUser: `U${app}`,
      bot: `B${app}`,
    },
  );
  if (verified) store.verifyRoute(route.id);
  return route;
}
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "hobnob-follow-"));
  const file = join(dir, "state.sqlite");
  const store = new Store(file);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, file };
}
function commands(store: Store) {
  return new Commands(
    store,
    new Operations(store, {
      async perform() {
        throw Error("follow must not submit a Slack operation");
      },
    }),
    new Slack(),
  );
}
function follow(
  store: Store,
  args: Record<string, unknown>,
  enabled = true,
  engine = "first",
) {
  return commands(store).inspect({
    command: enabled ? "follow" : "unfollow",
    resident: "alpha",
    engine,
    args,
  });
}
function envelope(route: Route, event: Record<string, unknown>) {
  return {
    api_app_id: route.app,
    team_id: route.team,
    authorizations: [
      {
        user_id: route.botUser,
        is_bot: true,
        team_id: route.installationTeam,
        enterprise_id: route.enterprise,
        is_enterprise_install: route.enterpriseInstall,
      },
    ],
    event: {
      type: "message",
      channel: "C1",
      user: "UHUMAN",
      text: "ordinary human message",
      ...event,
    },
  };
}
const ack = async () => {};
const mpim = (route: Route, event: Record<string, unknown>) =>
  envelope(route, { channel: "GMPIM", channel_type: "mpim", ...event });

test("an MPIM directly addresses each participating resident without a mention or follow", async (t) => {
  const { store, file } = fixture(t);
  const routes = [
    register(store),
    register(store, "beta", "first", "T1", "A2"),
  ];
  const intake = new Intake(store, () => 200_000);
  assert.equal(store.follows().length, 0);
  const ids: string[] = [];
  for (const route of routes) {
    const message = mpim(route, { ts: "100.001" });
    const item = await intake.receive(route, message, async () => {
      const reader = new Store(file);
      try {
        assert.equal(reader.items(route.resident)[0]?.kind, "dm");
        assert.equal(
          reader.facts().filter((f) => f.kind === "accepted").length,
          ids.length * 4 + 1,
        );
      } finally {
        reader.close();
      }
    });
    assert.equal(item?.kind, "dm");
    ids.push(item!.id);
    assert.equal(item!.source!.author, "UHUMAN");
    assert.equal(
      item!.source!.channelVisibility,
      "unknown",
      "an MPIM is not a private channel",
    );
    assert.equal(item!.source!.provenance, "live");
    assert.equal((await intake.receive(route, message, ack))?.id, item!.id);
    const reply = await intake.receive(
      route,
      mpim(route, {
        ts: "100.002",
        thread_ts: "50.001",
        subtype: "thread_broadcast",
      }),
      ack,
    );
    assert.equal(
      reply?.kind,
      "dm",
      "replies under an unfollowed root are also direct",
    );
    const fileOnly = await intake.receive(
      route,
      mpim(route, {
        ts: "100.003",
        subtype: "file_share",
        text: "",
        files: [{ id: "F1", name: "a.png" }],
      }),
      ack,
    );
    assert.equal(fileOnly?.kind, "dm");
    assert.equal(fileOnly!.source!.files[0]?.id, "F1");
    const edit = await intake.receive(
      route,
      mpim(route, {
        subtype: "message_changed",
        message: {
          ts: "100.001",
          user: "UHUMAN",
          text: "edited",
          edited: { ts: "100.004" },
        },
      }),
      ack,
    );
    assert.equal(edit?.kind, "dm", "edits retain the outer MPIM channel type");
    assert.equal(edit!.source!.channelVisibility, "unknown");
    assert.notEqual(edit!.revision, item!.revision);
  }
  assert.notEqual(
    ids[0],
    ids[1],
    "the two residents own separate attention items",
  );
  const delivered = new Map<string, string>();
  await new Delivery(store, async (address, _sender, document) => {
    delivered.set(address, document);
    return { state: "delivered" };
  }).tick(200_000);
  assert.deepEqual([...delivered.keys()].sort(), ["alpha", "beta"]);
  for (const doc of delivered.values()) {
    assert.ok(doc.includes("Channel: GMPIM"));
    assert.ok(doc.includes("Kind: dm"));
    assert.ok(doc.includes("Channel visibility: unknown"));
    assert.ok(
      doc.includes("--- Slack message (quoted) ---\n> ordinary human message"),
    );
  }
  assert.equal(store.facts().filter((f) => f.kind === "accepted").length, 8);
});

test("MPIM attention preserves installation, own-message, bot-budget, attending-route and hold gates", async (t) => {
  const { store } = fixture(t);
  const route = register(store),
    other = register(store, "alpha", "second", "T2", "A2"),
    peer = register(store, "beta", "first", "T1", "A3");
  const intake = new Intake(store, () => 200_000);
  let acked = false;
  await assert.rejects(
    intake.receive(
      route,
      { ...mpim(route, { ts: "100.001" }), api_app_id: other.app },
      async () => {
        acked = true;
      },
    ),
    /installation_mismatch/,
  );
  assert.equal(acked, false);
  for (const fields of [
    { user: route.botUser },
    { app_id: other.app },
    { bot_id: other.bot },
    { bot_profile: { id: other.bot, app_id: other.app } },
  ]) {
    assert.equal(
      await intake.receive(
        route,
        mpim(route, { ts: "100.001", ...fields }),
        ack,
      ),
      null,
    );
  }
  const automated = [
    { bot_id: "BOTHER" },
    { app_id: "AOTHER" },
    { bot_profile: { id: "BOTHER" } },
    { subtype: "bot_message" },
    { user: "USLACKBOT" },
    { user: "" },
    { user: peer.botUser },
    {
      user: peer.botUser,
      subtype: "file_share",
      files: [{ id: "FPEER", name: "peer.png" }],
    },
  ];
  for (const [index, fields] of automated.entries()) {
    const channel = `GBOTS${index}`;
    assert.equal(
      await intake.receive(
        route,
        mpim(route, { channel, ts: "99.001", ...fields }),
        ack,
      ),
      null,
    );
    for (let i = 0; i < 4; i++) {
      const item = await intake.receive(
        route,
        mpim(route, {
          channel,
          ts: `100.00${i}`,
          text: `<@${route.botUser}> explicit address`,
          ...fields,
        }),
        ack,
      );
      assert.equal(
        !!item,
        i < 3,
        "directly addressed automated traffic retains its three/hour budget",
      );
      if (item) assert.equal(item.kind, "mention");
    }
    assert.equal(
      (
        await intake.receive(
          route,
          mpim(route, { channel, ts: "100.010", subtype: "me_message" }),
          ack,
        )
      )?.kind,
      "dm",
      "human messages do not spend the automated budget",
    );
  }
  assert.equal(
    (
      await intake.receive(
        route,
        mpim(route, {
          channel: "GOTHERWORKSPACE",
          ts: "99.001",
          user: other.botUser,
        }),
        ack,
      )
    )?.kind,
    "dm",
    "a verified bot user from another workspace is not proof about this author",
  );
  const pending = register(store, "pending", "first", "T1", "APENDING", false);
  assert.equal(
    (
      await intake.receive(
        route,
        mpim(route, {
          channel: "GUNVERIFIED",
          ts: "99.001",
          user: pending.botUser,
        }),
        ack,
      )
    )?.kind,
    "dm",
    "an unverified registration must not classify someone as a bot",
  );
  store.follow(route.id, "CFOLLOW", "", true, 100_000);
  for (const subtype of [undefined, "file_share"]) {
    assert.equal(
      await intake.receive(
        route,
        envelope(route, {
          channel: "CFOLLOW",
          channel_type: "channel",
          ts: "200.001",
          user: peer.botUser,
          subtype,
        }),
        ack,
      ),
      null,
      "known peer bot authors stay quiet in channel follows too",
    );
  }
  assert.equal(
    (await intake.receive(route, mpim(route, { ts: "99.001" }), ack))?.kind,
    "dm",
  );
  const peerReply = {
    ts: "99.002",
    thread_ts: "99.001",
    user: peer.botUser,
    bot_id: peer.bot,
    app_id: peer.app,
    text: "ordinary bot reply",
  };
  assert.equal(
    await intake.receive(route, mpim(route, peerReply), ack),
    null,
    "another resident's unmentioned reply stays quiet even in a followed thread",
  );
  assert.equal(
    await intake.receive(
      route,
      mpim(route, {
        subtype: "message_changed",
        message: {
          ...peerReply,
          text: "edited bot reply",
          edited: { ts: "99.003" },
        },
      }),
      ack,
    ),
    null,
  );
  assert.equal(
    (
      await intake.receive(
        route,
        mpim(route, {
          ...peerReply,
          text: `<@${route.botUser}> explicit peer address`,
        }),
        ack,
      )
    )?.kind,
    "mention",
  );
  for (const subtype of [
    "group_join",
    "channel_join",
    "channel_purpose",
    "message_replied",
  ]) {
    assert.equal(
      await intake.receive(route, mpim(route, { ts: "99.004", subtype }), ack),
      null,
      "MPIM lifecycle notices stay quiet",
    );
  }
  for (const channel_type of ["group", "channel", "", undefined]) {
    assert.equal(
      await intake.receive(
        route,
        envelope(route, { channel: "GQUIET", channel_type, ts: "200.001" }),
        ack,
      ),
      null,
      "a G prefix alone must not imply MPIM",
    );
  }
  store.nominateRoom(
    [
      { route: route.id, channel: "GSHARED" },
      { route: other.id, channel: "GSHARED" },
    ],
    other.id,
    "explicit shared-room configuration",
  );
  assert.equal(
    await intake.receive(
      route,
      mpim(route, { channel: "GSHARED", ts: "200.001" }),
      ack,
    ),
    null,
  );
  assert.equal(
    (
      await intake.receive(
        other,
        mpim(other, { channel: "GSHARED", ts: "200.001" }),
        ack,
      )
    )?.kind,
    "dm",
  );
  store.hold("alpha", "loop brake", 200_000);
  const held = await intake.receive(route, mpim(route, { ts: "200.002" }), ack);
  assert.equal(
    held?.kind,
    "dm",
    "holds retain intake evidence but prevent dispatch",
  );
  let sent = 0;
  await new Delivery(store, async () => {
    sent++;
    return { state: "delivered" };
  }).tick(200_000);
  assert.equal(sent, 0);
  assert.equal(store.item(held!.id).delivery, "pending");
});

test("MPIM recovery classifies direct attention and converges with live events without a follow", async (t) => {
  const { store } = fixture(t),
    route = register(store);
  const intake = new Intake(store, () => 200_000),
    slack = new Slack();
  assert.equal(store.follows().length, 0);
  slack.add(route, {
    async apiCall(method) {
      if (method === "conversations.list")
        return {
          ok: true,
          channels: [
            { id: "GMPIM", is_mpim: true, is_private: true },
            { id: "GPRIVATE", is_member: true, is_private: true },
          ],
        };
      assert.equal(method, "conversations.history");
      return {
        ok: true,
        messages: [
          { ts: "100.001", user: "UHUMAN", text: "ordinary human message" },
        ],
      };
    },
  });
  await new Recovery(store, intake, slack).sweep(route, 200_000);
  const items = store.items();
  assert.equal(items.length, 1);
  const recovered = items[0]!;
  assert.equal(recovered.channel, "GMPIM");
  assert.equal(recovered.kind, "dm");
  assert.equal(recovered.source!.provenance, "recovered-current");
  assert.equal(recovered.source!.channelVisibility, "unknown");
  const live = await intake.receive(route, mpim(route, { ts: "100.001" }), ack);
  assert.equal(live?.id, recovered.id);
  assert.equal(store.facts().filter((f) => f.kind === "accepted").length, 1);
});

for (const channelType of ["channel", "group"]) {
  test(`${channelType} follow opts into new roots and replies, then delivers a source document`, async (t) => {
    const { store, file } = fixture(t),
      route = register(store);
    t.mock.method(Date, "now", () => 100_000);
    const intake = new Intake(store);
    const message = (ts: string, extra = {}) =>
      envelope(route, { ts, channel_type: channelType, ...extra });
    assert.equal(await intake.receive(route, message("99.001"), ack), null);
    assert.deepEqual(await follow(store, { channel: "C1" }), {
      route: route.id,
      followed: true,
      scope: "channel",
      channel: "C1",
      thread: null,
    });
    const item = await intake.receive(route, message("100.001"), async () => {
      const reader = new Store(file);
      try {
        assert.equal(reader.items()[0]?.kind, "channel");
      } finally {
        reader.close();
      }
    });
    assert.equal(item?.kind, "channel");
    const reply = await intake.receive(
      route,
      message("100.002", { thread_ts: "50.001" }),
      ack,
    );
    assert.equal(
      reply?.kind,
      "channel",
      "a new reply under an unaccepted old root is covered",
    );
    assert.equal(
      await intake.receive(route, message("100.003", { channel: "C2" }), ack),
      null,
    );
    const duplicate = await intake.receive(route, message("100.001"), ack);
    assert.equal(duplicate?.id, item?.id);
    assert.equal(
      duplicate?.kind,
      "channel",
      "the automatic thread follow does not relabel a duplicate",
    );
    assert.equal(store.facts().filter((f) => f.kind === "accepted").length, 2);
    const documents: string[] = [];
    await new Delivery(store, async (address, sender, document) => {
      assert.equal(address, "alpha");
      assert.equal(sender, "alpha-slack");
      documents.push(document);
      return { state: "delivered" };
    }).tick();
    assert.equal(documents.length, 1);
    assert.ok(documents[0]!.includes(`Item: ${item!.id}`));
    assert.ok(
      documents[0]!.includes(
        `Channel visibility: ${channelType === "channel" ? "public" : "private"}`,
      ),
    );
    assert.ok(documents[0]!.includes("> ordinary human message"));
    assert.ok(documents[0]!.includes("--- Slack message (quoted) ---\n"));
    assert.ok(
      documents[0]!.includes(
        `\n--- End Slack source ---\n\nRespond: hobnob reply --item ${item!.id}`,
      ),
    );
    assert.equal(store.item(item!.id).delivery, "delivered");
  });
}

test("channel subscriptions are frozen-route scoped and obey the shared-room attending gate", async (t) => {
  const { store } = fixture(t),
    first = register(store);
  const sibling = register(store, "alpha", "second", "T2", "A2");
  const other = register(store, "beta", "first", "T1", "A3");
  t.mock.method(Date, "now", () => 100_000);
  await assert.rejects(
    commands(store).inspect({
      command: "follow",
      resident: "alpha",
      args: { channel: "C1" },
    }),
    /ambiguous_engine/,
  );
  await follow(store, { channel: "C1" });
  const intake = new Intake(store);
  for (const route of [sibling, other])
    assert.equal(
      await intake.receive(route, envelope(route, { ts: "100.001" }), ack),
      null,
    );
  await follow(store, { channel: "C1" }, true, "second");
  store.nominateRoom(
    [
      { route: first.id, channel: "C1" },
      { route: sibling.id, channel: "C1" },
    ],
    first.id,
    "operator-established shared-room identity",
  );
  assert.equal(
    await intake.receive(sibling, envelope(sibling, { ts: "100.002" }), ack),
    null,
  );
  assert.ok(
    await intake.receive(first, envelope(first, { ts: "100.002" }), ack),
  );
  const replacement = register(store, "alpha", "first", "T1", "A4");
  assert.equal(
    await intake.receive(
      replacement,
      envelope(replacement, { ts: "100.003" }),
      ack,
    ),
    null,
  );
  assert.ok(store.follows().some((f) => f.route === first.id && f.root === ""));
});

test("malformed thread input cannot widen follow or unfollow to channel scope", async (t) => {
  const { store } = fixture(t);
  register(store);
  for (const enabled of [true, false]) {
    for (const thread of ["", null, 0, false, {}, "not-a-ts", undefined]) {
      await assert.rejects(
        follow(store, { channel: "C1", thread }, enabled),
        /invalid_timestamp/,
      );
      assert.deepEqual(store.follows(), []);
    }
    await assert.rejects(
      follow(store, { channel: "C1", typo: "100.001" }, enabled),
      /unsupported_command_or_argument/,
    );
    await assert.rejects(follow(store, {}, enabled), /invalid_slack_id/);
  }
});

test("unfollow removes exactly its scope, not overlaps or already accepted obligations", async (t) => {
  const { store } = fixture(t),
    route = register(store);
  t.mock.method(Date, "now", () => 100_000);
  await follow(store, { channel: "C1", thread: "50.001" });
  await follow(store, { channel: "C1" });
  const intake = new Intake(store);
  const item = await intake.receive(
    route,
    envelope(route, { ts: "100.001" }),
    ack,
  );
  await follow(store, { channel: "C1", thread: "50.001" }, false);
  assert.equal(
    store.followScope(route.id, "C1", "50.001", 100_000, "100.002"),
    "channel",
    "thread unfollow is not a mute",
  );
  await follow(store, { channel: "C1", thread: "50.001" });
  await follow(store, { channel: "C1" }, false);
  assert.equal(
    await intake.receive(route, envelope(route, { ts: "100.003" }), ack),
    null,
  );
  for (const [ts, root] of [
    ["100.004", "50.001"],
    ["100.005", item!.root],
  ]) {
    const reply = await intake.receive(
      route,
      envelope(route, { ts, thread_ts: root }),
      ack,
    );
    assert.equal(reply?.kind, "followup");
  }
  assert.equal(store.item(item!.id).status, "open");
  let delivered = false;
  store.hold("alpha", "boundary", 100_000);
  const delivery = new Delivery(store, async () => {
    delivered = true;
    return { state: "delivered" };
  });
  await follow(store, { channel: "C1" });
  assert.ok(
    await intake.receive(route, envelope(route, { ts: "100.006" }), ack),
    "hold does not discard accepted source",
  );
  await delivery.tick();
  assert.equal(
    delivered,
    false,
    "channel follow cannot bypass the persistent delivery hold",
  );
});

test("ambient following admits human content, not bots, missing authors or system subtypes", async (t) => {
  const { store } = fixture(t),
    route = register(store);
  const own = register(store, "alpha", "second", "T2", "A2");
  const other = register(store, "beta", "first", "T1", "A3");
  store.follow(route.id, "C1", "", true, 0);
  const intake = new Intake(store, () => 100_000);
  let sequence = 0;
  const receive = (extra: Record<string, unknown>) =>
    intake.receive(
      route,
      envelope(route, { ts: `100.${++sequence}`, ...extra }),
      ack,
    );
  for (const extra of [
    {},
    {
      text: "",
      files: [{ id: "F1", name: "drawing.png", mimetype: "image/png" }],
    },
    { subtype: "file_share" },
    { subtype: "me_message" },
    { subtype: "thread_broadcast", thread_ts: "10.001" },
    {
      subtype: "message_changed",
      message: {
        type: "message",
        ts: "100.999",
        user: "UHUMAN",
        text: "edited",
        edited: { ts: "100.9999" },
      },
    },
  ])
    assert.ok(await receive(extra), JSON.stringify(extra));
  for (const extra of [
    { bot_id: "BBOT" },
    { app_id: "ABOT" },
    { bot_profile: {} },
    { subtype: "bot_message" },
    { user: "USLACKBOT" },
    { user: "" },
    { user: undefined },
    { subtype: "channel_join" },
    { subtype: "channel_topic" },
    { subtype: "future_system_notice" },
    { subtype: 123 },
    { subtype: null },
    { user: other.botUser, bot_id: other.bot, app_id: other.app },
    { user: route.botUser },
    { bot_id: own.bot },
    { app_id: own.app },
    {
      bot_profile: { id: own.bot, app_id: own.app },
      text: `<@${route.botUser}> own echo`,
    },
  ])
    assert.equal(await receive(extra), null, JSON.stringify(extra));
  for (let i = 0; i < 4; i++) {
    const item = await receive({
      user: other.botUser,
      bot_id: other.bot,
      text: `<@${route.botUser}> addressed automated request`,
    });
    assert.equal(
      !!item,
      i < 3,
      "other resident's addressed bot stays under the durable budget",
    );
  }
  assert.ok(await receive({ text: `<@${route.botUser}> human request` }));
});

test("a human interaction on an own-bot message does not inherit bot identity or budget", async (t) => {
  const { store } = fixture(t),
    route = register(store);
  const intake = new Intake(store, () => 100_000);
  for (let i = 0; i < 4; i++) {
    const item = await intake.receive(
      route,
      {
        type: "block_actions",
        api_app_id: route.app,
        team: { id: route.team },
        enterprise: null,
        is_enterprise_install: false,
        user: { id: "UHUMAN" },
        trigger_id: `click-${i}`,
        container: { type: "message", channel_id: "C1", message_ts: "100.001" },
        message: {
          user: route.botUser,
          bot_id: route.bot,
          app_id: route.app,
          bot_profile: { id: route.bot, app_id: route.app },
          subtype: "bot_message",
          text: "Choose an action",
        },
        actions: [{ action_id: "choose", value: "one" }],
      },
      ack,
    );
    assert.equal(item?.kind, "interaction");
    assert.equal(item?.source?.author, "UHUMAN");
    assert.equal(item?.source?.bot, null);
    assert.equal(item?.source?.app, null);
  }
});

test("channel start boundaries survive reopen, duplicate follow, edits and unfollow/refollow", async (t) => {
  const { store, file } = fixture(t),
    route = register(store);
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  await follow(store, { channel: "C1" });
  now = 200_000;
  await follow(store, { channel: "C1" });
  assert.equal(store.follows()[0]?.since, 100_000);
  const reader = new Store(file);
  t.after(() => reader.close());
  const intake = new Intake(reader, () => now);
  for (const event of [
    { ts: "99.999" },
    {
      subtype: "message_changed",
      message: {
        ts: "99.999",
        user: "UHUMAN",
        text: "edited after follow",
        edited: { ts: "200.001" },
      },
    },
  ])
    assert.equal(
      await intake.receive(route, envelope(route, event), ack),
      null,
    );
  const accepted = await intake.receive(
    route,
    envelope(route, { ts: "100.000" }),
    ack,
  );
  assert.ok(accepted);
  await follow(store, { channel: "C1" }, false);
  now = 300_000;
  await follow(store, { channel: "C1" });
  assert.equal(store.follows().find((f) => !f.root)?.since, 300_000);
  assert.equal(
    await intake.receive(route, envelope(route, { ts: "250.001" }), ack),
    null,
  );
  assert.equal(
    (await intake.receive(route, envelope(route, { ts: "100.000" }), ack))?.id,
    accepted?.id,
  );
  assert.ok(
    await intake.receive(route, envelope(route, { ts: "300.001" }), ack),
  );
  // Pre-upgrade rows are JSON without since. Idempotent follow must not rewrite
  // their coverage or require a destructive data migration.
  const legacy = new DatabaseSync(file);
  legacy.prepare("INSERT INTO follows(id,data) VALUES(?,?)").run(
    digest([route.id, "CLEGACY", ""]),
    JSON.stringify({
      route: route.id,
      channel: "CLEGACY",
      root: "",
      until: null,
    }),
  );
  legacy.close();
  await follow(store, { channel: "CLEGACY" });
  assert.equal(
    reader.followScope(route.id, "CLEGACY", "10.001", now, "10.001"),
    "channel",
  );
});

test("bounded recovery uses persisted channel starts, converges with live intake and reports source visibility honestly", async (t) => {
  const { store, file } = fixture(t),
    route = register(store);
  for (const channel of ["CPUBLIC", "GPRIVATE", "CUNKNOWN"])
    store.follow(route.id, channel, "", true, 100_000);
  const restarted = new Store(file);
  t.after(() => restarted.close());
  restarted.recover(200_000);
  const intake = new Intake(restarted, () => 200_000),
    slack = new Slack();
  const channels = [
    { id: "CPUBLIC", is_member: true, is_private: false },
    { id: "GPRIVATE", is_member: true, is_private: true },
    { id: "CUNKNOWN", is_member: true },
    { id: "CQUIET", is_member: true, is_private: false },
    { id: "GINVISIBLE", is_member: false, is_private: true },
  ];
  const live = await intake.receive(
    route,
    envelope(route, {
      channel: "CPUBLIC",
      channel_type: "channel",
      ts: "100.001",
      text: "new",
    }),
    ack,
  );
  const visited: string[] = [];
  slack.add(route, {
    async apiCall(method, args = {}) {
      if (method === "conversations.list") return { ok: true, channels };
      visited.push(String(args.channel));
      return {
        ok: true,
        messages: [
          { ts: "99.001", user: "UHUMAN", text: "old" },
          { ts: "100.001", user: "UHUMAN", text: "new" },
          { ts: "100.002", user: "UHUMAN", bot_id: "BBOT", text: "automated" },
        ],
      };
    },
  });
  const recovery = new Recovery(restarted, intake, slack);
  await recovery.sweep(route, 200_000);
  const items = restarted.items();
  assert.equal(items.length, 3);
  assert.equal(items.find((i) => i.channel === "CPUBLIC")?.id, live?.id);
  for (const [channel, visibility] of [
    ["CPUBLIC", "public"],
    ["GPRIVATE", "private"],
    ["CUNKNOWN", "unknown"],
  ]) {
    const item = items.find((i) => i.channel === channel)!;
    assert.ok(
      documentFor(route, item).includes(`Channel visibility: ${visibility}`),
    );
    assert.ok(
      documentFor(route, { ...item, source: null }).includes(
        "Channel visibility: unknown",
      ),
    );
  }
  assert.ok(!visited.includes("GINVISIBLE"));
  assert.ok(recovery.coverage[0]?.gap.includes("unknown old-thread replies"));
  assert.equal(
    restarted.facts().filter((f) => f.kind === "accepted").length,
    3,
  );
});

test("recovery reports truncated thread coverage and selects newest roots first", async (t) => {
  const { store } = fixture(t),
    route = register(store);
  for (let i = 1; i <= 33; i++) store.follow(route.id, "C1", `${i}.001`, true);
  const slack = new Slack(),
    threads: string[] = [];
  slack.add(route, {
    async apiCall(method, args = {}) {
      if (method === "conversations.list")
        return { ok: true, channels: [{ id: "C1", is_member: true }] };
      if (method === "conversations.replies") threads.push(String(args.ts));
      return { ok: true, messages: [] };
    },
  });
  const recovery = new Recovery(store, new Intake(store), slack);
  await recovery.sweep(route);
  assert.equal(threads.length, 32);
  assert.equal(threads[0], "33.001");
  assert.equal(threads.at(-1), "2.001");
  assert.equal(recovery.coverage[0]?.complete, false);
  assert.ok(
    recovery.coverage[0]?.gap.includes("followed-thread budget exceeded"),
  );
});
