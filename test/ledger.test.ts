import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Store } from "../src/store.js";
import { Operations } from "../src/operations.js";
import { Ledger, type LogSocket } from "../src/ledger.js";
import { object } from "../src/model.js";
test("observations project the single durable fact and never claim a log delivery receipt", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const route = store.register(
    {
      slug: "alpha",
      address: "alpha",
      sender: "alpha-slack",
      lineage: "alpha",
    },
    "first",
    {
      app: "A1",
      team: "T1",
      installationTeam: "T1",
      enterprise: null,
      enterpriseInstall: false,
      botUser: "U1",
      bot: "B1",
    },
  );
  const receipt = {
    path: "/synthetic/artifact.png",
    bytes: 123,
    sha256: "synthetic-hash",
  };
  const operations = new Operations(store, {
    async perform() {
      return { kind: "confirmed", receipt };
    },
  });
  operations.prepare("alpha", "save", {
    route: route.id,
    action: "fetch",
    args: {},
    item: null,
    terminal: false,
  });
  assert.equal(store.facts().length, 0);
  const answer = await operations.submit("alpha", "save");
  const facts = store.facts();
  assert.equal(facts.length, 1);
  const sent: Record<string, unknown>[] = [],
    events = new EventEmitter();
  const socket: LogSocket = {
    readyState: 0,
    bufferedAmount: 0,
    addEventListener: (n, cb) => {
      events.on(n, cb);
    },
    send: (value) => {
      sent.push(JSON.parse(value));
    },
    close: () => {},
  };
  const ledger = new Ledger(store, "ws://synthetic.invalid", () => socket);
  ledger.tick(1000);
  assert.equal(store.unobserved().length, 1);
  socket.readyState = 1;
  events.emit("open");
  socket.bufferedAmount = 65 * 1024;
  ledger.tick(2000);
  assert.equal(store.unobserved().length, 1);
  socket.bufferedAmount = 0;
  ledger.tick(3000);
  ledger.tick(4000);
  const logs = sent.filter((packet) => packet.what === "log");
  assert.equal(logs.length, 1);
  const record = object(logs[0]!.with);
  assert.equal(record.what, "store");
  assert.equal(record.where, receipt.path);
  assert.equal(record.whom, undefined);
  assert.equal(object(record.with).fact_id, facts[0]!.id);
  assert.deepEqual(object(record.with).receipt, answer.receipt);
  assert.equal(store.unobserved().length, 0);
  assert.equal(store.facts().length, 1);
  assert.deepEqual((await operations.submit("alpha", "save")).receipt, receipt);
  assert.equal(store.facts().length, 1);
  ledger.close();
});
