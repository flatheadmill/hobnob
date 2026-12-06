import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.js";
import { Slack } from "../src/slack.js";
import { Files, inputs, destination } from "../src/files.js";
import { Operations } from "../src/operations.js";
import type { Json, Intent } from "../src/model.js";
import { digest, StorageFailure } from "../src/model.js";
import { WebAPIRateLimitedError } from "@slack/web-api";
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-files-"));
  const file = join(directory, "state.sqlite"),
    store = new Store(file);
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
  const slack = new Slack();
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, file, store, route, slack };
}
test("uploads stream exact bytes and confirm only the complete returned ID set", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  const path = join(directory, "fixture.bin"),
    bytes = Buffer.from([0, 1, 2, 255, 10]);
  writeFileSync(path, bytes);
  const calls: string[] = [];
  slack.add(route, {
    async apiCall(method) {
      calls.push(method);
      if (method === "files.getUploadURLExternal")
        return {
          ok: true,
          file_id: "F1",
          upload_url: "https://files.slack.com/upload/synthetic",
        };
      return { ok: true, files: [{ id: "F1" }] };
    },
  });
  let transferred = Buffer.alloc(0);
  const files = new Files(store, slack, async (_url, options) => {
    for await (const chunk of options!.body as ReadableStream<Uint8Array>)
      transferred = Buffer.concat([transferred, chunk]);
    return new Response("OK");
  });
  const operations = new Operations(store, files);
  operations.prepare("alpha", "upload", {
    route: route.id,
    action: "upload",
    args: { channel: "C1", files: (await inputs([path])) as unknown as Json },
    item: null,
    terminal: false,
  });
  const result = await operations.submit("alpha", "upload");
  assert.equal(
    result.state,
    "confirmed",
    JSON.stringify({ result, calls, transferred: transferred.length }),
  );
  assert.deepEqual(transferred, bytes);
  assert.deepEqual(calls, [
    "files.getUploadURLExternal",
    "files.completeUploadExternal",
  ]);
  assert.deepEqual(result.receipt?.files, ["F1"]);
  await operations.submit("alpha", "upload");
  assert.equal(calls.length, 2);
});
test("unknown file completion retains allocated IDs and cannot be repeated", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  const path = join(directory, "one");
  writeFileSync(path, "content");
  let completions = 0;
  slack.add(route, {
    async apiCall(method) {
      if (method === "files.getUploadURLExternal")
        return {
          ok: true,
          file_id: "F1",
          upload_url: "https://files.slack.com/upload/synthetic",
        };
      completions++;
      throw Error("timeout after possible acceptance");
    },
  });
  const files = new Files(store, slack, async (_url, options) => {
    for await (const _ of options!.body as ReadableStream<Uint8Array>) {
      /* drain */
    }
    return new Response("OK");
  });
  const operations = new Operations(store, files);
  operations.prepare("alpha", "upload", {
    route: route.id,
    action: "upload",
    args: { channel: "C1", files: (await inputs([path])) as unknown as Json },
    item: null,
    terminal: false,
  });
  assert.equal((await operations.submit("alpha", "upload")).state, "unknown");
  assert.deepEqual(store.operation("alpha", "upload")?.receipt?.files, ["F1"]);
  await operations.submit("alpha", "upload");
  assert.equal(completions, 1);
});
test("fetch publishes without clobbering and recovers link-before-receipt failure", async (t) => {
  const { directory, file, store, route, slack } = fixture(t);
  const output = join(directory, "fetched.bin"),
    bytes = Buffer.from("downloaded\0bytes\n");
  slack.add(
    route,
    {
      async apiCall() {
        return {
          ok: true,
          file: {
            id: "F1",
            size: bytes.length,
            url_private_download: "https://files.slack.com/synthetic",
          },
        };
      },
    },
    async () => new Response(bytes),
  );
  let failReceipt = false;
  const faulty = new Store(file, (point) => {
    if (failReceipt && point === "before-commit")
      throw Error("receipt disk fault");
  });
  t.after(() => faulty.close());
  const files = new Files(faulty, slack);
  const operations = new Operations(faulty, {
    async perform(route, op) {
      const result = await files.perform(route, op);
      failReceipt = true;
      return result;
    },
  });
  const intent: Intent = {
    route: route.id,
    action: "fetch",
    args: { file: "F1", output: destination(output) },
    item: null,
    terminal: false,
  };
  operations.prepare("alpha", "fetch", intent);
  await assert.rejects(
    operations.submit("alpha", "fetch"),
    /operational-store-failed/,
  );
  assert.deepEqual(readFileSync(output), bytes);
  assert.equal(store.operation("alpha", "fetch")?.state, "submitting");
  store.recover(Date.now());
  const recovered = new Files(store, slack);
  await recovered.reconcile();
  assert.equal(store.operation("alpha", "fetch")?.state, "confirmed");
  assert.equal(store.operation("alpha", "fetch")?.receipt?.bytes, bytes.length);
  assert.throws(() => destination(output), /destination_exists/);
});
test("file validation refuses symlinks, changed inputs and existing destinations", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  const path = join(directory, "one");
  writeFileSync(path, "first");
  symlinkSync(path, join(directory, "link"));
  await assert.rejects(inputs([join(directory, "link")]));
  assert.throws(() => destination(path), /destination_exists/);
  symlinkSync(directory, join(directory, "parent-link"));
  assert.throws(
    () => destination(join(directory, "parent-link/new")),
    /symlink_destination_parent/,
  );
  const checked = await inputs([path]);
  writeFileSync(path, "changed");
  const operations = new Operations(store, new Files(store, slack));
  operations.prepare("alpha", "changed", {
    route: route.id,
    action: "upload",
    args: { channel: "C1", files: checked as unknown as Json },
    item: null,
    terminal: false,
  });
  assert.equal((await operations.submit("alpha", "changed")).state, "rejected");
});

test("failed streaming never shares, preserves allocation IDs and permits an explicit retry", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  const path = join(directory, "one");
  writeFileSync(path, "content");
  let allocated = 0,
    completed = 0,
    offline = true;
  slack.add(route, {
    async apiCall(method) {
      if (method === "files.getUploadURLExternal")
        return {
          ok: true,
          file_id: `F${++allocated}`,
          upload_url: "https://files.slack.com/synthetic",
        };
      completed++;
      return { ok: true, files: [{ id: `F${allocated}` }] };
    },
  });
  const operations = new Operations(
    store,
    new Files(store, slack, async (_url, options) => {
      if (offline) throw Error("network interruption before sharing");
      for await (const _ of options!.body as ReadableStream<Uint8Array>) {
        /* drain */
      }
      return new Response("OK");
    }),
  );
  operations.prepare("alpha", "one", {
    route: route.id,
    action: "upload",
    args: { channel: "C1", files: (await inputs([path])) as unknown as Json },
    item: null,
    terminal: false,
  });
  const first = await operations.submit("alpha", "one");
  assert.equal(first.state, "known-not-submitted");
  assert.deepEqual(first.receipt?.files, ["F1"]);
  assert.equal(completed, 0);
  offline = false;
  const second = await operations.submit("alpha", "one");
  assert.equal(second.state, "confirmed");
  assert.deepEqual(second.receipt?.abandoned, ["F1"]);
  assert.equal(completed, 1);
});

test("upload restart before completion is retryable but its durable completing marker is unknown", (t) => {
  const { store, route } = fixture(t);
  for (const phase of ["allocating", "completing"]) {
    store.prepare(
      "alpha",
      phase,
      {
        route: route.id,
        action: "upload",
        args: {},
        item: null,
        terminal: false,
      },
      1,
    );
    store.beginSubmission("alpha", phase, 2);
    store.checkpoint("alpha", phase, { phase, files: ["F1"] }, 3);
  }
  store.recover(4);
  assert.equal(
    store.operation("alpha", "allocating")?.state,
    "known-not-submitted",
  );
  assert.equal(store.operation("alpha", "completing")?.state, "unknown");
});

test("recovery removes a private partial stage before publication but preserves unrelated files", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  const output = join(directory, "out"),
    stage = join(directory, `.hobnob-${digest(["alpha", "partial"])}.tmp`);
  store.prepare(
    "alpha",
    "partial",
    {
      route: route.id,
      action: "fetch",
      args: { output, file: "F1" },
      item: null,
      terminal: false,
    },
    1,
  );
  store.beginSubmission("alpha", "partial", 2);
  writeFileSync(stage, "partial", { mode: 0o600 });
  writeFileSync(join(directory, ".hobnob-unrelated.tmp"), "keep");
  store.recover(3);
  await new Files(store, slack).reconcile();
  assert.equal(existsSync(stage), false);
  assert.equal(existsSync(output), false);
  assert.ok(readdirSync(directory).includes(".hobnob-unrelated.tmp"));
  assert.equal(
    store.operation("alpha", "partial")?.state,
    "unknown",
    "cleanup alone is not a terminal assertion",
  );
});

test("fetch metadata throttling stays retryable and a compound checkpoint failure stays a store fault", async (t) => {
  const { directory, store, route, slack } = fixture(t);
  slack.add(route, {
    async apiCall() {
      throw new WebAPIRateLimitedError(5);
    },
  });
  const operations = new Operations(store, new Files(store, slack));
  operations.prepare("alpha", "fetch", {
    route: route.id,
    action: "fetch",
    args: { output: join(directory, "out"), file: "F1" },
    item: null,
    terminal: false,
  });
  const result = await operations.submit("alpha", "fetch");
  assert.equal(result.state, "known-not-submitted");
  assert.ok(result.retryAfter > Date.now());
  const broken = new Slack(Date.now, () => {
    throw new StorageFailure(Error("disk"));
  });
  broken.add(route, {
    async apiCall() {
      return { ok: true, channel: { id: "D1" } };
    },
  });
  const dm = new Operations(store, broken);
  dm.prepare("alpha", "dm", {
    route: route.id,
    action: "dm",
    args: { user: "U2", text: "hello" },
    item: null,
    terminal: false,
  });
  await assert.rejects(dm.submit("alpha", "dm"), StorageFailure);
  assert.equal(store.operation("alpha", "dm")?.state, "submitting");
});
