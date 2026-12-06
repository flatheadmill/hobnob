import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  copyFileSync,
  realpathSync,
  chmodSync,
  unlinkSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import type { Writable } from "node:stream";
import { listen, call } from "../src/ipc.js";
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
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-cli-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: temporary,
    HOBNOB_STATE: temporary,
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
  const requests: Record<string, unknown>[] = [];
  const server = await listen(
    join(temporary, "participant.socket"),
    async (request, emit) => {
      requests.push(request as Record<string, unknown>);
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
    HOBNOB_STATE: join(temporary, "state"),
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
});

test("reviewed DLS candidate validates snapshot shape and refuses source drift before admission", async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-review-"));
  t.after(() => {
    const unseal = (path: string) => {
      chmodSync(path, 0o700);
      for (const entry of readdirSync(path, { withFileTypes: true }))
        if (entry.isDirectory()) unseal(join(path, entry.name));
    };
    unseal(temporary);
    rmSync(temporary, { recursive: true, force: true });
  });
  for (const path of ["tools", "dist/src", "node_modules", "bin"])
    mkdirSync(join(temporary, path), { recursive: true });
  copyFileSync(
    join(repo, "tools/prepare-review.mjs"),
    join(temporary, "tools/prepare-review.mjs"),
  );
  copyFileSync(
    join(repo, "tools/verify-release.mjs"),
    join(temporary, "tools/verify-release.mjs"),
  );
  writeFileSync(join(temporary, "package.json"), '{"type":"module"}');
  writeFileSync(join(temporary, "package-lock.json"), "{}");
  writeFileSync(
    join(temporary, "dist/src/serve.js"),
    `import { readFileSync,closeSync } from 'node:fs';
const frame=readFileSync(3,'utf8'); closeSync(3);
if(!frame.startsWith('DLS-ADMISSION 1\\n') || JSON.stringify(process.env).includes('xapp-synthetic-private') || process.env.NODE_TLS_REJECT_UNAUTHORIZED || process.env.NODE_USE_ENV_PROXY || process.env.HTTPS_PROXY || process.env.NODE_EXTRA_CA_CERTS) process.exit(91);
process.stdout.write('startup pipe accepted\\n');\n`,
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: temporary,
    HOBNOB_STATE: join(temporary, "state"),
    HOBNOB_ATTENTION_SLUG: "fixture",
    PATH: join(temporary, "bin") + ":" + (process.env.PATH ?? ""),
  };
  writeFileSync(join(temporary, "bin/muster"), "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  const prepared = await run(
    process.execPath,
    [join(temporary, "tools/prepare-review.mjs")],
    env,
  );
  assert.equal(prepared.code, 0, prepared.err);
  writeFileSync(join(temporary, "bin/muster"), "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  env.PATH = join(temporary, "bin") + ":" + (process.env.PATH ?? "");
  const operation = JSON.parse(prepared.out).operation as string;
  const release = JSON.parse(prepared.out).release as string;
  const c = {
    version: 1,
    resident: "alpha",
    engine: "first",
    generation: "one",
    appToken: "xapp-synthetic-private",
    botToken: "xoxb-synthetic-private",
  };
  const row = ["hobnob", "alpha/first", JSON.stringify(c)]
    .map((value) => Buffer.from(value).toString("base64"))
    .join("\t");
  writeFileSync(join(temporary, "fixture-frame"), `DLS-ADMISSION 1\n${row}\n`);
  const zshctl = realpathSync(
    spawnSync("which", ["zshctl"], { encoding: "utf8" }).stdout.trim(),
  );
  const slurp = join(dirname(dirname(zshctl)), "share/zshctl/functions/slurp");
  const script = join(temporary, "probe.zsh");
  writeFileSync(
    script,
    `emulate -L zsh -o pipefail\nautoload -Uz '${slurp}'\nsource '${operation}'\ntypeset -A secret=()\nfunction dls_token_snapshot { REPLY=$(<'${temporary}/fixture-frame')$'\\n'; fixture_frame=$REPLY; }\nfunction dls_admit_snapshot { [[ $# == 3 ]] || return 65; secret[$1]=$fixture_frame; }\n:admit:hobnob-serve || exit $?\n:dls:hobnob-serve\n`,
  );
  const good = await run("zsh", [script], env);
  assert.equal(good.code, 0, good.err + good.out);
  assert.equal(good.out, "startup pipe accepted\n");
  writeFileSync(
    join(temporary, "dist/src/serve.js"),
    'throw Error("drifted source must never execute");',
  );
  env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  env.NODE_USE_ENV_PROXY = "1";
  env.HTTPS_PROXY = "http://synthetic.invalid";
  assert.equal(
    (await run("zsh", [script], env)).code,
    0,
    "working tree rebuild does not mutate reviewed release; environmental overrides are removed",
  );
  chmodSync(release, 0o700);
  writeFileSync(join(release, "added.js"), "// unreviewed");
  assert.equal(
    (await run("zsh", [script], env)).code,
    69,
    "added file refuses admission",
  );
  unlinkSync(join(release, "added.js"));
  symlinkSync(join(temporary, "dist/src/serve.js"), join(release, "link.js"));
  assert.equal(
    (await run("zsh", [script], env)).code,
    69,
    "symlink refuses admission",
  );
  unlinkSync(join(release, "link.js"));
  chmodSync(join(release, "dist/src/serve.js"), 0o600);
  writeFileSync(
    join(release, "dist/src/serve.js"),
    "throw Error('changed release');",
  );
  const drift = await run("zsh", [script], env);
  assert.equal(drift.code, 69);
  assert.equal(drift.out, "");
  assert.ok(!drift.err.includes("synthetic-private"));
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
    [join(repo, "dist/src/serve.js"), "3", temporary, "a".repeat(64)],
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
  (child.stdio[3] as Writable).end("DLS-ADMISSION 1\n");
  const code = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  clearTimeout(deadline);
  assert.equal(code, 1, error);
  assert.ok(!error.includes("Unhandled 'error' event"));
});
