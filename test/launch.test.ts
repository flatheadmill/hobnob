import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  cpSync,
  symlinkSync,
  realpathSync,
  unlinkSync,
  existsSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { xdgCases } from "./xdg.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
function run(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  return new Promise<{ code: number | null; out: string; err: string }>(
    (resolve, reject) => {
      const child = spawn(command, args, {
        env,
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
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
    },
  );
}

test("stable nested DLS handoff retains its admitted config but launches current Hobnob code", async (t) => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "hobnob-launch-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const checkout = join(temporary, "checkout"),
    caller = join(temporary, "caller");
  for (const path of [
    "bin",
    ".config/hobnob",
    ".config/dls",
    ".local/share/dls/extensions",
    "caller/libexec",
    "checkout/dist/src",
  ])
    mkdirSync(join(temporary, path), { recursive: true, mode: 0o700 });
  cpSync(join(repo, "dls"), join(checkout, "dls"), { recursive: true });
  cpSync(join(repo, "libexec"), join(checkout, "libexec"), { recursive: true });
  for (const file of ["model.js", "credentials.js"])
    cpSync(join(repo, "dist/src", file), join(checkout, "dist/src", file));
  writeFileSync(join(checkout, "package.json"), '{"type":"module"}');
  const link = join(temporary, ".local/share/dls/extensions/hobnob");
  symlinkSync(join(checkout, "dls"), link);
  const config = join(temporary, ".config/hobnob/config.zsh");
  const configuration = (
    attention: string,
  ) => `typeset -gA hobnob=( attention ${attention} ledger '' )
dls_secrets[hobnob:serve:alpha/first/app]='Fake/Vault/Item/app'
dls_secrets[hobnob:serve:alpha/first/bot]='Fake/Vault/Item/bot'
`;
  writeFileSync(config, configuration("fixture"), { mode: 0o600 });
  writeFileSync(
    join(temporary, ".config/dls/config.zsh"),
    'source "${${XDG_CONFIG_HOME:#[^/]*}:-$HOME/.config}/hobnob/config.zsh" || exit 78\n',
  );
  writeFileSync(
    join(caller, "libexec/serve"),
    "print -ru2 'decoy launcher ran'; exit 99\n",
  );
  const taps = join(temporary, "taps");
  writeFileSync(
    join(temporary, "bin/muster"),
    `#!/bin/zsh -f
[[ ! -e /dev/fd/3 ]] || { print -r -- 'credential-fd-leaked' >> '${taps}'; exit 93; }
print -r -- "$*" >> '${taps}'
`,
    { mode: 0o700 },
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: temporary,
    PATH: join(temporary, "bin") + ":" + process.env.PATH,
    XDG_DATA_HOME: join(temporary, ".local/share"),
    XDG_CONFIG_HOME: undefined,
    XDG_STATE_HOME: undefined,
    XDG_CACHE_HOME: undefined,
    ZSHCTL_HELP_TEXT: "1",
    COLUMNS: "100",
    NODE_OPTIONS: "",
    NODE_PATH: "/untrusted-node-path",
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://synthetic.invalid",
    HOBNOB_STATE: "/untrusted-state",
  };
  // The fake daemon exercises the actual admission parser. No Slack or live DLS.
  const fakeServe = (
    version: number,
    state = join(temporary, ".local/state/hobnob"),
    attention = "fixture",
  ) => `import { readFileSync, fstatSync } from 'node:fs';
import { readAdmission } from './credentials.js';
const credentials = readAdmission(3);
try { fstatSync(3); process.exit(91); } catch {}
if (readFileSync(0).length || process.argv[2] !== '3' || process.argv[3] !== ${JSON.stringify(state)} || process.argv[4] !== '' || process.argv[5] !== ${JSON.stringify(attention)}) process.exit(92);
if (JSON.stringify(process.env).includes('synthetic-private') || JSON.stringify(process.argv).includes('synthetic-private') || process.env.NODE_TLS_REJECT_UNAUTHORIZED || process.env.NODE_PATH || process.env.NODE_USE_ENV_PROXY || process.env.HTTPS_PROXY || process.env.HOBNOB_STATE) process.exit(94);
if (credentials[0].resident !== 'alpha' || credentials[0].appToken !== 'xapp-synthetic-private' || credentials[0].botToken !== 'xoxb-synthetic-private') process.exit(95);
process.stdout.write('startup ${version} accepted '+credentials.length+'\\n');
`;
  const serve = join(checkout, "dist/src/serve.js");
  writeFileSync(serve, fakeServe(1));
  writeFileSync(join(checkout, "next.js"), fakeServe(2));
  const operation = join(link, "commands/hobnob/serve/command.zsh");
  const stable = readFileSync(operation, "utf8");
  assert.doesNotMatch(
    stable,
    /\bbuiltin\s+(?:print|printf)\b|[a-f0-9]{64}|shasum|\.review|verify-release/,
  );
  assert.match(stable, /^\s+print -r -- "HOBNOB-CREDENTIALS 1 /m);
  assert.match(stable, /^\s+printf '%s\\t%s\\n' /m);
  assert.ok(
    !readFileSync(join(checkout, "libexec/serve"), "utf8").includes(
      "config.zsh",
    ),
  );
  const zshctl = realpathSync(
    spawnSync("which", ["zshctl"], { encoding: "utf8" }).stdout.trim(),
  );
  const slurp = join(dirname(dirname(zshctl)), "share/zshctl/functions/slurp");
  const dls = process.env.DLS_SOURCE ?? join(repo, "../dls");
  for (const args of [
    ["hobnob", "--help"],
    ["hobnob", "serve", "--help"],
  ]) {
    const help = await run(join(dls, "bin/dls"), args, env, caller);
    assert.equal(help.code, 0, help.err);
    assert.ok(help.out.includes("Hobnob"));
  }
  writeFileSync(
    join(temporary, "bin/dls"),
    '#!/bin/zsh -f\nprint -r -- "$*"\n',
    { mode: 0o700 },
  );
  const publicServe = await run(
    join(repo, "bin/hobnob"),
    ["serve"],
    env,
    caller,
  );
  assert.equal(publicServe.code, 0, publicServe.err);
  assert.equal(publicServe.out, "hobnob serve\n");
  const probe = join(temporary, "probe.zsh");
  writeFileSync(
    probe,
    `emulate -L zsh -o pipefail
autoload -Uz '${slurp}'
fpath=( '${dls}/share/dls/functions' $fpath )
autoload -Uz dls_ref dls_decode _dls_cache_require _dls_command_name
source '${dls}/share/dls/commands/serve/command.zsh'
typeset -A dls_secrets=() dls_files=() secret=() _dls_cache=()
typeset -a _dls_masks=()
source "$HOME/.config/dls/config.zsh"
source '${operation}'
function abend { exit 98; }
function dls_fetch { print -ru2 'unexpected provider access'; return 99; }
function dls_execute { _dls_command_name; }
:execute:hobnob:serve || exit $?
typeset operation_name=$REPLY
[[ $operation_name = hobnob:serve ]] || exit 96
[[ \${1:-} != identity ]] || { print -r -- "$operation_name"; exit; }
typeset _dls_source=snapshot
_dls_cache[Fake/Vault/Item/app]='${Buffer.from("xapp-synthetic-private").toString("base64")}'
_dls_cache[Fake/Vault/Item/bot]='${Buffer.from("xoxb-synthetic-private").toString("base64")}'
if [[ \${1:-} = expand ]]; then
    dls_secrets[hobnob:serve:beta/second/app]='Fake/Vault/Item/app'
    dls_secrets[hobnob:serve:beta/second/bot]='Fake/Vault/Item/bot'
fi
[[ \${1:-} != cache-miss ]] || unset '_dls_cache[Fake/Vault/Item/bot]'
_dls_resolve_secrets "$operation_name" || exit $?
(( \${#_dls_masks} == \${#secret} )) || exit 97
[[ \${1:-} != missing ]] || unset 'secret[alpha/first/bot]'
[[ \${1:-} != wrong ]] || secret[alpha/first/app]='xoxb-wrong-kind'
[[ \${1:-} != oversized ]] || secret[alpha/first/app]=xapp-\${(l:4097::a:)}
[[ \${1:-} != newline ]] || secret[alpha/first/bot]=$'xoxb-synthetic\\nprivate'
[[ \${1:-} != extra ]] || secret[unselected]='xapp-not-selected'
[[ \${1:-} != no-config ]] || unset hobnob
if [[ \${1:-} = no-source ]]; then
    # Redefining a loaded body clears Zsh's source metadata. Without the guard,
    # its derived root would be '.' and the caller's decoy would receive fd 3.
    functions[:dls:hobnob:serve]=$functions[:dls:hobnob:serve]
fi
if [[ \${1:-} = flags ]]; then :dls:hobnob:serve --secret unselected; exit $?; fi
if [[ \${1:-} = update ]]; then
    # Neither utility replacement nor editing config reloads the already-defined
    # DLS body or its admitted globals. Only the utility changes on the next call.
    print -r -- 'typeset -gA hobnob=( attention changed ledger bad )' > '${config}'
    :dls:hobnob:serve || exit $?
    command cp '${checkout}/next.js' '${serve}'
fi
:dls:hobnob:serve
`,
  );
  const identity = await run("zsh", [probe, "identity"], env, caller);
  assert.equal(identity.code, 0, identity.err);
  assert.equal(identity.out, "hobnob:serve\n");
  const good = await run("zsh", [probe], env, caller);
  assert.equal(good.code, 0, good.err + good.out);
  assert.equal(good.out, "startup 1 accepted 1\n");
  const expanded = await run("zsh", [probe, "expand"], env, caller);
  assert.equal(expanded.code, 0, expanded.err);
  assert.equal(expanded.out, "startup 1 accepted 2\n");
  for (const entry of xdgCases(temporary, "state")) {
    writeFileSync(serve, fakeServe(1, entry.directory));
    const launched = await run(
      "zsh",
      [probe],
      { ...env, XDG_STATE_HOME: entry.value },
      caller,
    );
    assert.equal(launched.code, 0, `${entry.value}: ${launched.err}`);
    assert.equal(launched.out, "startup 1 accepted 1\n");
  }
  for (const [index, entry] of xdgCases(temporary, "config").entries()) {
    mkdirSync(entry.directory, { recursive: true, mode: 0o700 });
    const file = join(entry.directory, "config.zsh"),
      attention = `config-${index}`;
    writeFileSync(file, configuration(attention), { mode: 0o600 });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(entry.directory).mode & 0o777, 0o700);
    writeFileSync(serve, fakeServe(1, undefined, attention));
    const launched = await run(
      "zsh",
      [probe],
      { ...env, XDG_CONFIG_HOME: entry.value },
      caller,
    );
    assert.equal(launched.code, 0, `${entry.value}: ${launched.err}`);
    assert.equal(launched.out, "startup 1 accepted 1\n");
  }
  writeFileSync(config, configuration("fixture"));
  writeFileSync(serve, fakeServe(1));
  const noSource = await run("zsh", [probe, "no-source"], env, caller);
  assert.equal(noSource.code, 70);
  assert.equal(noSource.out, "");
  assert.equal(noSource.err, "");
  for (const mode of [
    "missing",
    "wrong",
    "oversized",
    "newline",
    "cache-miss",
    "flags",
    "extra",
    "no-config",
  ]) {
    const refused = await run("zsh", [probe, mode], env, caller);
    assert.notEqual(refused.code, 0, mode);
    assert.equal(refused.out, "");
    assert.ok(!refused.err.includes("synthetic-private"), mode);
    assert.ok(!refused.err.includes("unexpected provider access"), mode);
    assert.ok(!refused.err.includes("decoy launcher ran"), mode);
  }
  const updated = await run("zsh", [probe, "update"], env, caller);
  assert.equal(updated.code, 0, updated.err);
  assert.equal(updated.out, "startup 1 accepted 1\nstartup 2 accepted 1\n");
  assert.equal(readFileSync(operation, "utf8"), stable);
  writeFileSync(config, configuration("fixture"));
  writeFileSync(serve, "process.exit(12);\n");
  const failed = await run("zsh", [probe], env, caller);
  assert.equal(failed.code, 12, failed.err);
  assert.ok(readFileSync(taps, "utf8").includes("tap --slug fixture"));
  assert.ok(!readFileSync(taps, "utf8").includes("credential-fd-leaked"));
  unlinkSync(serve);
  const absent = await run("zsh", [probe], env, caller);
  assert.equal(absent.code, 69, absent.err);
  assert.ok(absent.err.includes("npm run build"));
  assert.ok(!absent.err.includes("synthetic-private"));
  // Success does not cause unexpected-exit attention.
  writeFileSync(taps, "");
  writeFileSync(serve, fakeServe(1));
  assert.equal((await run("zsh", [probe], env, caller)).code, 0);
  assert.equal(readFileSync(taps, "utf8"), "");
  unlinkSync(config);
  // The old non-XDG path is not a fallback secret inventory.
  mkdirSync(join(temporary, ".hobnob"), { mode: 0o700 });
  writeFileSync(
    join(temporary, ".hobnob/config.zsh"),
    configuration("fixture"),
    { mode: 0o600 },
  );
  const noConfig = await run(
    join(dls, "bin/dls"),
    ["hobnob", "serve", "--help"],
    env,
    caller,
  );
  assert.equal(noConfig.code, 78);
  writeFileSync(config, configuration("fixture") + "if\n");
  const brokenConfig = await run(
    join(dls, "bin/dls"),
    ["hobnob", "serve", "--help"],
    env,
    caller,
  );
  assert.equal(brokenConfig.code, 78, brokenConfig.err);
});

test("ordinary builds clear stale files and remove partial output on failure", async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "hobnob-build-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  for (const path of ["tools", "bin", "dist"])
    mkdirSync(join(temporary, path), { recursive: true });
  cpSync(join(repo, "tools/build.mjs"), join(temporary, "tools/build.mjs"));
  writeFileSync(join(temporary, "dist/retired.js"), "stale");
  const compiler = join(temporary, "bin/tsc");
  const fakeCompiler = (code: number) => `#!/bin/sh
mkdir -p dist/src
echo 'current build' > dist/src/serve.js
exit ${code}
`;
  const env = {
    ...process.env,
    PATH: join(temporary, "bin") + ":" + process.env.PATH,
  };
  writeFileSync(compiler, fakeCompiler(0), { mode: 0o700 });
  const built = await run(
    process.execPath,
    ["tools/build.mjs"],
    env,
    temporary,
  );
  assert.equal(built.code, 0, built.err);
  assert.equal(existsSync(join(temporary, "dist/retired.js")), false);
  assert.equal(
    readFileSync(join(temporary, "dist/src/serve.js"), "utf8"),
    "current build\n",
  );
  writeFileSync(compiler, fakeCompiler(7), { mode: 0o700 });
  const failed = await run(
    process.execPath,
    ["tools/build.mjs"],
    env,
    temporary,
  );
  assert.equal(failed.code, 7, failed.err);
  assert.equal(existsSync(join(temporary, "dist")), false);
});
