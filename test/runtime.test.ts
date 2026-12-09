import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { WebAPIPlatformError } from "@slack/web-api";
import { Store } from "../src/store.js";
import { type Route, Refusal, object } from "../src/model.js";
import { webClient, classify } from "../src/slack.js";
import { Scheduler } from "../src/scheduler.js";
import { parseAdmission, type Credential } from "../src/credentials.js";
import { start } from "../src/runtime.js";
import { call } from "../src/ipc.js";
import { Intake } from "../src/intake.js";
import {
  VerifiedSocket,
  type ConnectionFactories,
} from "../src/connections.js";
import type { SlackWebSocket } from "@slack/socket-mode/dist/src/SlackWebSocket.js";

function route(
  store: Store,
  resident: string,
  team: string,
  app: string,
): Route {
  return store.register(
    {
      slug: resident,
      lineage: resident,
      address: resident,
      sender: `${resident}-slack`,
    },
    app,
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
}
function event(route: Route, ts = "123.001"): unknown {
  return {
    api_app_id: route.app,
    team_id: route.team,
    authorizations: [
      {
        is_bot: true,
        user_id: route.botUser,
        team_id: route.team,
        enterprise_id: null,
        is_enterprise_install: false,
      },
    ],
    event: {
      type: "message",
      channel: "C1",
      ts,
      text: `<@${route.botUser}> hello`,
      user: "UPERSON",
    },
  };
}
const credentials = (resident: string, app: string): Credential => ({
  version: 1,
  resident,
  engine: app,
  appToken: `xapp-synthetic-${app}`,
  botToken: `xoxb-synthetic-${app}`,
});

test("static startup inventory is complete, bounded, paired and independent of token custody", () => {
  const rows = (c: Credential) => [
    `${c.resident}/${c.engine}/app\t${c.appToken}`,
    `${c.resident}/${c.engine}/bot\t${c.botToken}`,
  ];
  const frame = (lines: string[], count = lines.length) =>
    Buffer.from(
      `HOBNOB-CREDENTIALS 1 ${count}\n` +
        lines.map((line) => line + "\n").join(""),
    );
  const a = credentials("alpha", "A1"),
    b = credentials("beta", "A2");
  assert.deepEqual(parseAdmission(frame(rows(a))), [a]);
  assert.deepEqual(parseAdmission(frame([...rows(a), ...rows(b)])), [a, b]);
  assert.deepEqual(parseAdmission(frame([])), []);
  assert.throws(
    () => parseAdmission(frame([...rows(a), ...rows(a)])),
    /duplicate/,
  );
  assert.throws(
    () => parseAdmission(frame(rows(a), 4)),
    /incomplete_admission/,
    "a cut at a row boundary cannot silently admit a subset",
  );
  assert.throws(
    () => parseAdmission(frame(rows(a), 1)),
    /incomplete_admission/,
  );
  assert.throws(
    () => parseAdmission(frame(rows(a).slice(0, 1))),
    /incomplete_credential_pair/,
  );
  for (const key of [
    "op://vault/item/field",
    "alpha/first/app/extra",
    "alpha:bot/first/app",
    "alpha/first/other",
  ])
    assert.throws(() =>
      parseAdmission(frame([`${key}\txapp-synthetic-private`])),
    );
  assert.throws(
    () => parseAdmission(Buffer.from("DLS-ADMISSION 1\n")),
    /invalid_admission/,
  );
  assert.throws(
    () => parseAdmission(Buffer.from("HOBNOB-CREDENTIALS 1 0\n\n")),
    /incomplete_admission/,
  );
  assert.throws(
    () => parseAdmission(Buffer.alloc(1048577)),
    /admission_too_large/,
  );
  assert.throws(() => parseAdmission(frame([], 129)), /admission_too_large/);
  for (const token of [
    "",
    "xoxb-wrong-kind",
    "/private/tmp/credential-file",
    "xapp-tab\there",
    "xapp-carriage\rreturn",
    "xapp-" + "a".repeat(4097),
  ])
    assert.throws(() => parseAdmission(frame(rows({ ...a, appToken: token }))));
});

test("pinned Web API surfaces 429 without sleeping or retrying and conceals SDK errors", async () => {
  let calls = 0;
  const web = webClient("xoxb-synthetic-private", {
    fetch: async () => {
      calls++;
      return new Response("{}", {
        status: 429,
        headers: { "retry-after": "5" },
      });
    },
  });
  const began = Date.now();
  await assert.rejects(
    web.apiCall("chat.postMessage", { channel: "C1", text: "hello" }),
    (error) => {
      assert.deepEqual(classify(error), { kind: "rate-limited", seconds: 5 });
      return true;
    },
  );
  assert.equal(calls, 1);
  assert.ok(Date.now() - began < 1000);
  assert.equal(
    classify(new WebAPIPlatformError({ ok: false, error: "internal_error" }))
      .kind,
    "unknown",
  );
  assert.equal(
    classify(new WebAPIPlatformError({ ok: false, error: "fatal_error" })).kind,
    "unknown",
  );
  assert.equal(
    classify(new WebAPIPlatformError({ ok: false, error: "missing_scope" }))
      .kind,
    "rejected",
  );
});

test("raw pinned socket captures ack and verifies hello before readiness", async () => {
  let hello = false,
    failure = "";
  class Probe extends VerifiedSocket {
    receive(value: unknown, socket?: SlackWebSocket) {
      return this.onWebSocketMessage(JSON.stringify(value), false, socket);
    }
  }
  const probe = new Probe(
    "A1",
    "xapp-synthetic-private",
    () => {
      hello = true;
    },
    (why) => {
      failure = why;
    },
  );
  let count = 0,
    ack: (() => Promise<void>) | undefined,
    sent = "";
  probe.on("slack_event", (value) => {
    count++;
    ack = value.ack;
  });
  await probe.receive({
    type: "hello",
    connection_info: { app_id: "A1" },
    num_connections: 1,
  });
  assert.equal(hello, true);
  const socket = {
    isActive: () => true,
    readyState: 1,
    send: (value: string, callback: () => void) => {
      sent = value;
      callback();
    },
  } as unknown as SlackWebSocket;
  await probe.receive(
    {
      type: "events_api",
      envelope_id: "envelope-one",
      payload: { event: { type: "message" } },
    },
    socket,
  );
  assert.equal(count, 1);
  assert.equal(sent, "");
  await ack!();
  assert.equal(JSON.parse(sent).envelope_id, "envelope-one");
  await probe.receive({ type: "hello", connection_info: { app_id: "AOTHER" } });
  assert.equal(failure, "application-token-mismatch");
});

test("one daemon routes three apps, publishes prepared IDs first and keeps operator reopen separate", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hobnob-runtime-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const store = new Store(join(directory, "state.sqlite"));
  const routes = [
    route(store, "alpha", "T1", "A1"),
    route(store, "alpha", "T2", "A2"),
    route(store, "beta", "T1", "A3"),
  ];
  store.close();
  const sockets = new Map<string, EventEmitter>();
  let posts = 0;
  const factories: ConnectionFactories = {
    web: (token) => ({
      async apiCall(method, args) {
        const current = routes.find((r) => token.endsWith(r.app))!;
        if (method === "auth.test")
          return {
            ok: true,
            team_id: current.team,
            user_id: current.botUser,
            bot_id: current.bot,
          };
        if (method === "bots.info")
          return {
            ok: true,
            bot: {
              id: current.bot,
              app_id: current.app,
              user_id: current.botUser,
            },
          };
        if (method === "conversations.list") return { ok: true, channels: [] };
        if (method === "chat.postMessage") {
          posts++;
          return { ok: true, channel: args?.channel, ts: "200.001" };
        }
        if (method === "chat.update" || method === "chat.delete")
          return { ok: true, channel: args?.channel, ts: args?.ts };
        throw Error("unexpected fake method");
      },
    }),
    socket: (app, _token, hello) => {
      const socket = new EventEmitter();
      sockets.set(app, socket);
      return Object.assign(socket, {
        async start() {
          hello(1);
        },
        async disconnect() {},
      });
    },
  };
  const runtime = await start(
    {
      directory,
      attention: "fixture",
      ledgerUrl: "",
      factories,
      send: async () => ({ state: "delivered" }),
    },
    [
      credentials("alpha", "A1"),
      credentials("alpha", "A2"),
      credentials("beta", "A3"),
    ],
  );
  t.after(() => runtime.stop());
  assert.equal(sockets.size, 3);
  assert.equal(
    statSync(join(directory, "participant.socket")).mode & 0o777,
    0o600,
  );
  let acked = false;
  sockets.get("A1")!.emit("slack_event", {
    body: event(routes[0]!),
    ack: async () => {
      acked = true;
    },
  });
  for (let i = 0; i < 50 && !acked; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(acked);
  const inspect = new Store(join(directory, "state.sqlite"));
  const item = inspect.items("alpha")[0]!;
  inspect.close();
  const frames: Record<string, unknown>[] = [];
  await call(
    join(directory, "participant.socket"),
    {
      command: "reply",
      resident: "alpha",
      item: item.id,
      operation: "reply-one",
      args: { text: "answer" },
    },
    (value) => frames.push(value as Record<string, unknown>),
  );
  assert.equal(frames[0]?.type, "prepared");
  assert.equal(frames[1]?.state, "confirmed");
  assert.equal(posts, 1);
  const edited: Record<string, unknown>[] = [];
  await call(
    join(directory, "participant.socket"),
    {
      command: "update",
      resident: "alpha",
      engine: "A1",
      operation: "edit-own-thread-reply",
      args: { channel: "C1", message: "200.001", text: "corrected answer" },
    },
    (value) => edited.push(object(value)),
  );
  assert.equal(
    edited[1]?.state,
    "confirmed",
    "durable own-post proof permits editing a reply absent from root history",
  );
  await call(
    join(directory, "participant.socket"),
    {
      command: "reply",
      resident: "alpha",
      item: item.id,
      operation: "reply-one",
      args: { text: "answer" },
    },
    () => {},
  );
  assert.equal(posts, 1);
  const errors: unknown[] = [];
  await call(
    join(directory, "participant.socket"),
    {
      command: "say",
      resident: "alpha",
      args: { channel: "C1", text: "ambiguous" },
    },
    (value) => errors.push(value as { error: string }),
  );
  assert.deepEqual(errors, [{ error: "ambiguous_engine" }]);
  await call(
    join(directory, "participant.socket"),
    { command: "reopen", resident: "alpha", args: {} },
    (value) => errors.push(value as { error: string }),
  );
  assert.ok(JSON.stringify(errors).includes("ambiguous_engine"));
  await call(
    join(directory, "participant.socket"),
    { command: "reopen", resident: "beta", args: {} },
    (value) => errors.push(value as { error: string }),
  );
  assert.ok(JSON.stringify(errors).includes("unsupported_capability"));
  await call(
    join(directory, "participant.socket"),
    { command: "stop", args: {} },
    (value) => errors.push(value as { error: string }),
  );
  assert.ok(JSON.stringify(errors).includes("operator_command_required"));
  const late = new Store(join(directory, "state.sqlite"));
  route(late, "beta", "T2", "A4");
  late.close();
  let status: Record<string, unknown> = {};
  await call(
    join(directory, "participant.socket"),
    { command: "status", args: {} },
    (value) => {
      status = object(value);
    },
  );
  const states = status.engines as Record<string, unknown>[];
  assert.equal(states.find((e) => e.engine === "A1")?.status, "ready");
  assert.equal(states.find((e) => e.engine === "A1")?.admitted, true);
  assert.ok(Number(states.find((e) => e.engine === "A1")?.verifiedAt) > 0);
  assert.ok(Number(status.startedAt) > 0);
  assert.equal(status.stateDirectory, directory);
  assert.deepEqual(status.launch, { attention: "fixture", ledger: null });
  assert.equal(object(status.ledger).configured, false);
  assert.equal(
    object(states.find((e) => e.engine === "A1")?.identity).app,
    "A1",
  );
  assert.equal(
    object(states.find((e) => e.engine === "A1")?.identity).team,
    "T1",
  );
  assert.equal(
    states.find((e) => e.engine === "A1")?.credentialSource,
    "dls-static-secrets",
  );
  assert.equal(states.find((e) => e.engine === "A4")?.status, "not-admitted");
  assert.equal(
    sockets.size,
    3,
    "late configuration never opens another owner in the admitted generation",
  );
  await runtime.stop();
  assert.equal(await runtime.stopped, false);
});

test("planned shutdown drains a submitted result; a bounded drain leaves its unresolved marker recoverable", async (t) => {
  for (const drain of [true, false]) {
    const directory = mkdtempSync(join(tmpdir(), "hobnob-drain-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const store = new Store(join(directory, "state.sqlite"));
    const a = route(store, "alpha", "T1", "A1");
    store.close();
    let release: () => void = () => {},
      entered: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
        release = resolve;
      }),
      submitting = new Promise<void>((resolve) => {
        entered = resolve;
      });
    let terminated = false;
    const runtime = await start(
      {
        directory,
        drainMs: drain ? 1000 : 10,
        terminate: () => {
          terminated = true;
        },
        factories: {
          web: () => ({
            async apiCall(method, args) {
              if (method === "auth.test")
                return {
                  ok: true,
                  team_id: a.team,
                  user_id: a.botUser,
                  bot_id: a.bot,
                };
              if (method === "bots.info")
                return {
                  ok: true,
                  bot: { id: a.bot, app_id: a.app, user_id: a.botUser },
                };
              if (method === "conversations.list")
                return { ok: true, channels: [] };
              entered();
              await gate;
              return { ok: true, channel: args?.channel, ts: "123.001" };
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
        send: async () => ({ state: "delivered" }),
      },
      [credentials("alpha", "A1")],
    );
    const frames: Record<string, unknown>[] = [];
    const outcome = call(
      join(directory, "participant.socket"),
      {
        command: "say",
        resident: "alpha",
        operation: "one",
        args: { channel: "C1", text: "hello" },
      },
      (value) => frames.push(object(value)),
    );
    const checked = drain
      ? outcome
      : assert.rejects(outcome, /local_result_unknown/);
    await submitting;
    const stopping = runtime.stop();
    if (drain) release();
    await stopping;
    await checked;
    assert.equal(terminated, !drain);
    assert.equal(await runtime.stopped, false);
    const recovered = new Store(join(directory, "state.sqlite"));
    recovered.recover(Date.now());
    assert.equal(
      recovered.operation("alpha", "one")?.state,
      drain ? "confirmed" : "unknown",
    );
    if (drain) assert.equal(frames[1]?.state, "confirmed");
    recovered.close();
  }
});

test("bounded fair scheduler preserves sibling acknowledgments through a 1000-event durable burst", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hobnob-burst-"));
  const store = new Store(join(directory, "state.sqlite"));
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const a = route(store, "alpha", "T1", "A1"),
    b = route(store, "beta", "T2", "A2");
  const intake = new Intake(store),
    scheduler = new Scheduler(4, 128);
  let count = 0,
    siblingAt = 0;
  const began = performance.now();
  // Backpressure is explicit. Keep a finite window in flight while producing
  // 1000 real commits, rather than hiding an unbounded queue behind promises.
  const burst = Array.from({ length: 16 }, async (_, lane) => {
    for (let i = lane; i < 1000; i += 16)
      await scheduler.submit(a.id, async () => {
        await intake.receive(
          a,
          event(a, `123.${String(i).padStart(6, "0")}`),
          async () => {
            count++;
          },
        );
      });
  });
  await scheduler.submit(b.id, async () => {
    await intake.receive(b, event(b), async () => {
      siblingAt = performance.now() - began;
    });
  });
  assert.ok(
    siblingAt < 1000,
    `sibling ack ${siblingAt}ms exceeds 1000ms fixture budget`,
  );
  await Promise.all(burst);
  assert.equal(count, 1000);
  assert.equal(store.items().length, 1001);
  t.diagnostic(
    `1000 durable events: ${(performance.now() - began).toFixed(0)}ms; sibling ack: ${siblingAt.toFixed(0)}ms (budget 1000ms)`,
  );
  scheduler.stop();
  await assert.rejects(
    scheduler.submit("x", async () => {}),
    Refusal,
  );
});
