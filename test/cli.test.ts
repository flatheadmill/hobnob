import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  existsSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import type { Writable } from "node:stream";
import { listen, call } from "../src/ipc.js";
import { start } from "../src/runtime.js";
import { xdgCases } from "./xdg.js";
const repo = fileURLToPath(new URL("../../", import.meta.url));
function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  stdin = "",
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    child.stdout.on("data", (data) => {
      out += data;
    });
    child.stderr.on("data", (data) => {
      err += data;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(stdin);
  });
}
test("zshctl help, resident binding, stdin bytes and generated operation records use the real grammar", async (t) => {
  // Keep the default nested state/socket path below macOS's Unix socket limit.
  const temporary = mkdtempSync(join(realpathSync("/tmp"), "hobnob-cli-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const state = join(temporary, ".local/state/hobnob");
  mkdirSync(state, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: temporary,
    XDG_CONFIG_HOME: undefined,
    XDG_STATE_HOME: undefined,
    MUSTER_WINDOW_SLUG: "alpha",
    ZSHCTL_HELP_TEXT: "1",
    COLUMNS: "100",
  };
  const binary = join(repo, "bin/hobnob");
  const help = await run(binary, ["--help"], env);
  assert.equal(help.code, 0, help.err);
  assert.ok(help.out.includes("HOBNOB"));
  for (const command of readdirSync(join(repo, "share/hobnob/commands"))) {
    const result = await run(binary, [command, "--help"], env);
    assert.equal(result.code, 0, `${command}: ${result.err}`);
  }
  const refused = await run(binary, ["manifest", "--slug", "beta"], env);
  assert.equal(refused.code, 1);
  assert.ok(refused.err.includes("resident_environment_conflict"));
  const rendered = await run(binary, ["manifest"], env);
  assert.equal(rendered.code, 0, rendered.err);
  const renderedManifest = JSON.parse(rendered.out);
  assert.deepEqual(renderedManifest.display_information, { name: "Alpha" });
  assert.deepEqual(renderedManifest.features.bot_user, {
    display_name: "Alpha",
    always_online: false,
  });
  assert.deepEqual(renderedManifest.features.app_home, {
    messages_tab_enabled: true,
    messages_tab_read_only_enabled: false,
  });
  const requests: Record<string, unknown>[] = [];
  const server = await listen(
    join(state, "participant.socket"),
    async (request, emit) => {
      requests.push(request as Record<string, unknown>);
      const data = request as {
        command: string;
        args: Record<string, unknown>;
      };
      if (["follow", "unfollow"].includes(data.command)) {
        await emit({
          scope: Object.hasOwn(data.args, "thread") ? "thread" : "channel",
        });
        return;
      }
      await emit({ type: "prepared", operation: "generated-one" });
      await emit({ state: "unknown", key: "generated-one" });
    },
    () => {
      throw Error("unexpected server fault");
    },
  );
  t.after(() => server.close());
  const posted = await run(
    binary,
    ["reply", "--item", "item-one", "--interim"],
    env,
    "hello\n\n",
  );
  assert.equal(posted.code, 4, posted.err);
  assert.deepEqual(JSON.parse(posted.out.split("\n")[0]!), {
    type: "prepared",
    operation: "generated-one",
  });
  assert.deepEqual(requests[0], {
    command: "reply",
    resident: "alpha",
    item: "item-one",
    args: { interim: true, text: "hello\n\n" },
  });
  for (const command of ["follow", "unfollow"]) {
    for (const thread of [undefined, "123.456", ""]) {
      const result = await run(
        binary,
        [
          command,
          "--engine",
          "first",
          "--channel",
          "C1",
          ...(thread === undefined ? [] : ["--thread", thread]),
        ],
        env,
      );
      assert.equal(result.code, 0, result.err);
      assert.deepEqual(
        requests.at(-1),
        {
          command,
          resident: "alpha",
          engine: "first",
          args: { channel: "C1", ...(thread === undefined ? {} : { thread }) },
        },
        "an explicitly empty thread must reach the service for rejection, not become channel scope",
      );
    }
  }
});

test("registration preserves existing main-seat instructions without adopting or forking a session", async (t) => {
  const temporary = mkdtempSync(
    join(realpathSync(tmpdir()), "hobnob-register-"),
  );
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const file = join(temporary, "main.md");
  writeFileSync(file, "Existing independent instructions.\n");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: temporary,
    XDG_CONFIG_HOME: undefined,
    XDG_STATE_HOME: undefined,
    MUSTER_WINDOW_SLUG: "alpha",
  };
  const args = [
    "register",
    "--engine",
    "first",
    "--team",
    "T1",
    "--app",
    "A1",
    "--bot-user",
    "U1",
    "--bot",
    "B1",
    "--instructions",
    file,
  ];
  const first = await run(join(repo, "bin/hobnob"), args, env);
  assert.equal(first.code, 0, first.err);
  assert.equal(
    JSON.parse(first.out).stateDirectory,
    join(temporary, ".local/state/hobnob"),
  );
  assert.ok(
    readFileSync(file, "utf8").startsWith("Existing independent instructions."),
  );
  assert.ok(
    readFileSync(file, "utf8").includes("Read Hobnob Muster messages promptly"),
  );
  assert.equal((await run(join(repo, "bin/hobnob"), args, env)).code, 0);
  assert.equal(
    readFileSync(file, "utf8").split("<!-- hobnob resident instructions -->")
      .length,
    2,
  );
  const custom = join(temporary, "state space"),
    directory = join(custom, "hobnob");
  const result = await run(join(repo, "bin/hobnob"), args, {
    ...env,
    XDG_STATE_HOME: custom,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(JSON.parse(result.out).stateDirectory, directory);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(join(directory, "state.sqlite")).mode & 0o777, 0o600);
  assert.ok(
    existsSync(join(temporary, ".local/state/hobnob/state.sqlite")),
    "choosing a new base never silently moves or merges the old store",
  );
});

test("participant and operator clients use XDG state without sourcing configuration", async (t) => {
  const home = mkdtempSync(join(realpathSync("/tmp"), "hobnob-xdg-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const configHome = join(home, "config space");
  mkdirSync(join(configHome, "hobnob"), { recursive: true });
  writeFileSync(
    join(configHome, "hobnob/config.zsh"),
    "this is deliberately invalid Zsh (((\n",
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: configHome,
    MUSTER_WINDOW_SLUG: "alpha",
  };
  for (const entry of xdgCases(home, "state")) {
    mkdirSync(entry.directory, { recursive: true, mode: 0o700 });
    const participant = await listen(
      join(entry.directory, "participant.socket"),
      async (_request, emit) => {
        await emit({ directory: entry.directory });
      },
      () => {},
    );
    const operator = await listen(
      join(entry.directory, "operator.socket"),
      async (_request, emit) => {
        await emit({ directory: entry.directory });
      },
      () => {},
    );
    try {
      for (const command of ["status", "stop"]) {
        const result = await run(join(repo, "bin/hobnob"), [command], {
          ...env,
          XDG_STATE_HOME: entry.value,
        });
        assert.equal(result.code, 0, `${entry.value}: ${result.err}`);
        assert.deepEqual(JSON.parse(result.out), {
          directory: entry.directory,
        });
      }
    } finally {
      await Promise.all([participant.close(), operator.close()]);
    }
  }
  const override = join(home, "override");
  mkdirSync(override);
  const server = await listen(
    join(override, "participant.socket"),
    async (_request, emit) => {
      await emit({ directory: override });
    },
    () => {},
  );
  try {
    const explicit = await run(
      process.execPath,
      [join(repo, "dist/src/client.js"), "status", "--state", override],
      { ...env, XDG_STATE_HOME: join(home, "elsewhere") },
    );
    assert.equal(explicit.code, 0, explicit.err);
    assert.deepEqual(JSON.parse(explicit.out), { directory: override });
  } finally {
    await server.close();
  }
});

test("an overlong custom state socket path fails in the runtime and client", async (t) => {
  const home = mkdtempSync(join(realpathSync("/tmp"), "hobnob-long-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stateHome = join(home, "long".repeat(40)),
    directory = join(stateHome, "hobnob");
  await assert.rejects(start({ directory }, []));
  const result = await run(join(repo, "bin/hobnob"), ["status"], {
    ...process.env,
    HOME: home,
    XDG_STATE_HOME: stateHome,
    MUSTER_WINDOW_SLUG: "alpha",
  });
  assert.notEqual(result.code, 0);
  assert.equal(result.out, "");
});

test("a prepared record without a terminal result remains unknown on local EOF", async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-eof-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const server = await listen(
    join(temporary, "p.sock"),
    async (_value, emit) => {
      await emit({ type: "prepared", operation: "one" });
    },
    () => {},
  );
  t.after(() => server.close());
  await assert.rejects(
    call(join(temporary, "p.sock"), {}, () => {}),
    /local_result_unknown/,
  );
});

test("a departed foreground reader drains and reports unexpected exit without an uncaught EPIPE", async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-parent-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const child = spawn(
    process.execPath,
    [join(repo, "dist/src/serve.js"), "3", temporary, "", "fixture"],
    {
      stdio: ["ignore", "pipe", "pipe", "pipe"],
      env: { HOME: temporary, PATH: process.env.PATH },
    },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  const deadline = setTimeout(() => child.kill("SIGKILL"), 5000);
  let error = "";
  child.stderr!.on("data", (bytes) => {
    error += bytes;
  });
  child.stdout!.destroy();
  (child.stdio[3] as Writable).end("HOBNOB-CREDENTIALS 1 0\n");
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  clearTimeout(deadline);
  assert.equal(code, 1, error);
  assert.ok(!error.includes("Unhandled 'error' event"));
});
