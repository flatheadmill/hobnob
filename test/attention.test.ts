import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.js";
import { Intake } from "../src/intake.js";
import { Delivery } from "../src/delivery.js";
import { Connections, type ConnectionFactories } from "../src/connections.js";
import { Slack } from "../src/slack.js";
import { Recovery } from "../src/recovery.js";
import { EventEmitter } from "node:events";
import { type Route, StorageFailure } from "../src/model.js";
import { WebAPIPlatformError } from "@slack/web-api";
function route(store: Store, who: string, app: string): Route {
  const route = store.register(
    { slug: who, address: who, sender: `${who}-slack`, lineage: who },
    app,
    {
      app,
      team: "T1",
      installationTeam: "T1",
      enterprise: null,
      enterpriseInstall: false,
      botUser: `U${app}`,
      bot: `B${app}`,
    },
  );
  store.verifyRoute(route.id);
  return route;
}
function body(route: Route, ts: string) {
  return {
    api_app_id: route.app,
    team_id: route.team,
    authorizations: [
      {
        user_id: route.botUser,
        is_bot: true,
        team_id: route.team,
        enterprise_id: null,
        is_enterprise_install: false,
      },
    ],
    event: {
      type: "message",
      channel: "C1",
      user: "UOTHER",
      ts,
      text: `<@${route.botUser}> request`,
    },
  };
}
test("a blocked Muster destination does not block a sibling; hold reports dispatch already in flight", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const a = route(store, "alpha", "A1"),
    b = route(store, "beta", "A2");
  const intake = new Intake(store);
  const one = await intake.receive(a, body(a, "123.001"), async () => {});
  const two = await intake.receive(b, body(b, "123.002"), async () => {});
  let release: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent: string[] = [];
  const delivery = new Delivery(store, async (address) => {
    sent.push(address);
    if (address === "alpha") await blocked;
    return { state: "delivered" };
  });
  const running = delivery.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.item(two!.id).delivery, "delivered");
  assert.deepEqual(store.hold("alpha", "boundary", Date.now()), [
    { resident: "alpha", kind: "delivery", id: one!.id },
  ]);
  await intake.receive(a, body(a, "123.003"), async () => {});
  await delivery.tick();
  assert.deepEqual(sent.sort(), ["alpha", "beta"]);
  release!();
  await running;
});
test("interactions commit source and actor; failed acknowledgments recover the same item", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const a = route(store, "alpha", "A1"),
    intake = new Intake(store);
  const interaction = {
    type: "block_actions",
    api_app_id: a.app,
    team: { id: a.team },
    enterprise: null,
    is_enterprise_install: false,
    user: { id: "UOTHER" },
    trigger_id: "one",
    container: { type: "message", channel_id: "C1", message_ts: "123.001" },
    message: { text: "Pick a color" },
    actions: [{ action_id: "color", value: "blue" }],
  };
  await assert.rejects(
    intake.receive(a, interaction, async () => {
      throw Error("ack lost");
    }),
  );
  const first = store.items()[0]!;
  const repeated = await intake.receive(a, interaction, async () => {});
  assert.equal(repeated?.id, first.id);
  assert.equal(first.source?.author, "UOTHER");
  assert.deepEqual(first.source?.actions, [{ id: "color", value: "blue" }]);
});

test("an open obligation keeps its automatic thread follow alive beyond body retention", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const a = route(store, "alpha", "A1");
  let now = 1000;
  const intake = new Intake(store, () => now);
  const first = await intake.receive(a, body(a, "100.001"), async () => {});
  now += 8 * 86_400_000;
  store.expire(now);
  const followup = body(a, "200.001");
  followup.event.text = "unmentioned human follow-up";
  Object.assign(followup.event, { thread_ts: first!.root });
  assert.ok(await intake.receive(a, followup, async () => {}));
  store.follow(a.id, "C1", first!.root, false);
  assert.equal(
    store.following(a.id, "C1", first!.root, now),
    false,
    "explicit unfollow still wins",
  );
});
test("mis-paired bot credentials disable their route while sibling applications remain ready", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const routes = [route(store, "alpha", "A1"), route(store, "beta", "A2")];
  const factories: ConnectionFactories = {
    web: (token) => ({
      async apiCall(method) {
        const expected = routes.find((r) => token.endsWith(r.app))!;
        if (method === "auth.test")
          return {
            ok: true,
            team_id: "T1",
            user_id: expected.botUser,
            bot_id: expected.bot,
          };
        return {
          ok: true,
          bot: {
            id: expected.bot,
            user_id: expected.botUser,
            app_id: expected.app === "A1" ? "AOTHER" : "A2",
          },
        };
      },
    }),
    socket: (_app, _token, hello) =>
      Object.assign(new EventEmitter(), {
        async start() {
          hello(1);
        },
        async disconnect() {},
      }),
  };
  let fatal = false;
  const connections = new Connections(
    store,
    new Slack(),
    new Intake(store),
    () => {
      fatal = true;
    },
    factories,
  );
  await connections.start(
    routes.map((r) => ({
      version: 1,
      resident: r.resident,
      engine: r.app,
      appToken: `xapp-synthetic-${r.app}`,
      botToken: `xoxb-synthetic-${r.app}`,
    })),
  );
  assert.equal(connections.engines[0]?.status, "disabled");
  assert.equal(connections.engines[1]?.status, "ready");
  assert.equal(fatal, false);
  await connections.stop();
});

test("a revoked static credential is visible as a definitive engine fault", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  route(store, "alpha", "A1");
  const connections = new Connections(
    store,
    new Slack(),
    new Intake(store),
    () => {
      throw Error("unexpected daemon fault");
    },
    {
      web: () => ({
        async apiCall() {
          throw new WebAPIPlatformError({ ok: false, error: "token_revoked" });
        },
      }),
      socket: (_a, _t, hello) =>
        Object.assign(new EventEmitter(), {
          async start() {
            hello(1);
          },
          async disconnect() {},
        }),
    },
  );
  t.after(() => connections.stop());
  await connections.start([
    {
      version: 1,
      resident: "alpha",
      engine: "A1",
      appToken: "xapp-synthetic-private",
      botToken: "xoxb-synthetic-private",
    },
  ]);
  assert.equal(connections.engines[0]?.admitted, true);
  assert.equal(connections.engines[0]?.verifiedAt, null);
  assert.equal(connections.engines[0]?.status, "disabled");
  assert.equal(connections.engines[0]?.failure, "slack:token_revoked");
});
test("recovery preserves a page-wide high watermark and marks current source revision", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const a = route(store, "alpha", "A1"),
    slack = new Slack();
  slack.add(a, {
    async apiCall(method, args) {
      if (method === "conversations.list")
        return { ok: true, channels: [{ id: "D1", is_im: true }] };
      if (!args?.cursor)
        return {
          ok: true,
          messages: [{ ts: "100.009", user: "UOTHER", text: "new" }],
          response_metadata: { next_cursor: "next" },
        };
      return {
        ok: true,
        messages: [{ ts: "100.001", user: "UOTHER", text: "old" }],
      };
    },
  });
  const recovery = new Recovery(store, new Intake(store), slack);
  await recovery.sweep(a, 100_000);
  assert.equal(store.cursor(a.id, "D1", ""), "100.009");
  assert.equal(store.items().length, 2);
  assert.ok(
    store.items().every((i) => i.source?.provenance === "recovered-current"),
  );
});
test("recovery propagates a shared commit failure instead of calling it a Slack coverage gap", async (t) => {
  let fault = false;
  const store = new Store(":memory:", () => {
    if (fault) throw Error("injected disk failure");
  });
  t.after(() => store.close());
  const a = route(store, "alpha", "A1"),
    slack = new Slack();
  slack.add(a, {
    async apiCall(method) {
      return method === "conversations.list"
        ? { ok: true, channels: [{ id: "D1", is_im: true }] }
        : {
            ok: true,
            messages: [{ ts: "100.001", text: "request", user: "UOTHER" }],
          };
    },
  });
  fault = true;
  await assert.rejects(
    new Recovery(store, new Intake(store), slack).sweep(a, 100_000),
    StorageFailure,
  );
});

test("transient verification and reconnect readiness never ack-and-drop a matching installation", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const a = route(store, "alpha", "A1");
  let now = 1000,
    offline = true,
    starts = 0;
  t.mock.method(Date, "now", () => now);
  let hello: (count: number) => void = () => {};
  const socket = Object.assign(new EventEmitter(), {
    async start() {
      starts++;
      hello(1);
    },
    async disconnect() {},
  });
  const connections = new Connections(
    store,
    new Slack(),
    new Intake(store),
    () => {
      throw Error("unexpected fatal");
    },
    {
      web: () => ({
        async apiCall(method) {
          if (offline) throw Error("offline");
          return method === "auth.test"
            ? { ok: true, team_id: a.team, user_id: a.botUser, bot_id: a.bot }
            : {
                ok: true,
                bot: { id: a.bot, app_id: a.app, user_id: a.botUser },
              };
        },
      }),
      socket: (_app, _token, ready) => {
        hello = ready;
        return socket;
      },
    },
  );
  t.after(() => connections.stop());
  await connections.start([
    {
      version: 1,
      resident: "alpha",
      engine: "A1",
      appToken: "synthetic",
      botToken: "synthetic",
    },
  ]);
  let acked = 0;
  const envelope = {
    body: body(a, "100.001"),
    ack: async () => {
      acked++;
    },
  };
  socket.emit("slack_event", envelope);
  assert.equal(acked, 0);
  assert.equal(store.items().length, 0);
  offline = false;
  now += 30_001;
  await connections.retry();
  assert.equal(connections.engines[0]!.status, "ready");
  socket.emit("slack_event", envelope);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(acked, 1);
  assert.equal(store.items().length, 1);
  socket.emit("reconnecting");
  assert.equal(connections.engines[0]!.status, "disconnected");
  socket.emit("slack_event", envelope);
  assert.equal(acked, 1);
  now += 30_001;
  await connections.retry();
  assert.equal(starts, 1, "SDK owns its own active reconnect");
  hello(1);
  assert.equal(connections.engines[0]!.status, "ready");
});

test("a broken intake handler is app-local, while a commit fault is daemon-wide and unacknowledged", async (t) => {
  let disk = false;
  const store = new Store(":memory:", () => {
    if (disk) throw Error("disk");
  });
  t.after(() => store.close());
  const a = route(store, "alpha", "A1"),
    intake = new Intake(store);
  let fatal = 0,
    acked = 0;
  const socket = new EventEmitter();
  const connections = new Connections(
    store,
    new Slack(),
    intake,
    () => {
      fatal++;
    },
    {
      web: () => ({
        async apiCall(method) {
          return method === "auth.test"
            ? { ok: true, team_id: a.team, user_id: a.botUser, bot_id: a.bot }
            : {
                ok: true,
                bot: { id: a.bot, app_id: a.app, user_id: a.botUser },
              };
        },
      }),
      socket: (_a, _t, hello) =>
        Object.assign(socket, {
          async start() {
            hello(1);
          },
          async disconnect() {},
        }),
    },
  );
  t.after(() => connections.stop());
  await connections.start([
    {
      version: 1,
      resident: "alpha",
      engine: "A1",
      appToken: "synthetic",
      botToken: "synthetic",
    },
  ]);
  const original = intake.receive.bind(intake);
  intake.receive = async () => {
    throw Error("handler bug");
  };
  const send = async () => {
    socket.emit("slack_event", {
      body: body(a, "100.001"),
      ack: async () => {
        acked++;
      },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  };
  await send();
  assert.equal(fatal, 0);
  assert.equal(acked, 0);
  intake.receive = original;
  disk = true;
  await send();
  assert.equal(fatal, 1);
  assert.equal(acked, 0);
});
