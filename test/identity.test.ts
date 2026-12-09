import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  cpSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { WebAPIPlatformError, WebAPIRateLimitedError } from "@slack/web-api";
import { identity } from "../src/identity.js";
import { type Credential } from "../src/credentials.js";
import { type SlackClient } from "../src/slack.js";

const pair: Credential = {
  version: 1,
  resident: "alpha",
  engine: "first",
  appToken: "xapp-selected-private",
  botToken: "xoxb-selected-private",
};
const auth = {
  ok: true,
  team_id: "T123",
  user_id: "W123",
  bot_id: "B123",
  is_enterprise_install: false,
};
const bot = { id: "B123", user_id: "W123", app_id: "A123", deleted: false };
const expected = {
  slug: "alpha",
  engine: "first",
  team: "T123",
  app: "A123",
  "bot-user": "W123",
  bot: "B123",
  enterprise: null,
  "installation-team": "T123",
  "enterprise-install": false,
  verification: {
    botToken: "auth.test+bots.info",
    appToken: "shape-checked-not-verified",
  },
};
function fixture(
  authResult: unknown = auth,
  botResult: unknown = { ok: true, bot },
) {
  const calls: unknown[] = [];
  return {
    calls,
    makeClient: (token: string): SlackClient => {
      assert.equal(token, pair.botToken);
      return {
        async apiCall(method, args) {
          calls.push([method, args]);
          if (method === "auth.test") return authResult;
          assert.equal(method, "bots.info");
          return botResult;
        },
      };
    },
  };
}

test("identity uses only the selected bot for two reads and emits bounded registration evidence", async () => {
  const client = fixture(
    { ...auth, token: pair.botToken, url: "private-data" },
    { ok: true, bot: { ...bot, name: pair.appToken } },
  );
  const result = await identity([pair], "alpha", "first", client.makeClient);
  assert.deepEqual(result, expected);
  assert.deepEqual(client.calls, [
    ["auth.test", {}],
    ["bots.info", { bot: "B123", team_id: "T123" }],
  ]);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024);
  assert.doesNotMatch(JSON.stringify(result), /private|xoxb-|xapp-/);
  const grid = fixture({ ...auth, enterprise_id: "E123" });
  assert.equal(
    (await identity([pair], "alpha", "first", grid.makeClient)).enterprise,
    "E123",
  );
  assert.equal(
    (
      await identity(
        [pair],
        "alpha",
        "first",
        fixture({ ...auth, enterprise_id: "" }).makeClient,
      )
    ).enterprise,
    null,
  );
  const longest = (prefix: string) => prefix + "1".repeat(63);
  const bounded = fixture(
    {
      ...auth,
      team_id: longest("T"),
      user_id: longest("U"),
      bot_id: longest("B"),
      enterprise_id: longest("E"),
    },
    {
      ok: true,
      bot: {
        ...bot,
        id: longest("B"),
        user_id: longest("U"),
        app_id: longest("A"),
      },
    },
  );
  const named = { ...pair, resident: "r".repeat(96), engine: "e".repeat(96) };
  assert.ok(
    Buffer.byteLength(
      JSON.stringify(
        await identity(
          [named],
          named.resident,
          named.engine,
          bounded.makeClient,
        ),
      ),
    ) +
      1 <=
      1024,
  );
});

test("identity rejects missing, extra, mismatched or incomplete pairs before client creation", async () => {
  for (const admitted of [
    [],
    [pair, { ...pair, resident: "beta" }],
    [{ ...pair, resident: "beta" }],
    [{ ...pair, engine: "other" }],
    [{ ...pair, appToken: "" }],
    [{ ...pair, botToken: "xoxp-not-a-bot" }],
  ]) {
    let created = false;
    await assert.rejects(
      identity(admitted, "alpha", "first", () => {
        created = true;
        throw Error("must not create");
      }),
    );
    assert.equal(created, false);
  }
  await assert.rejects(
    identity([pair], "alpha/escape", "first", () => {
      throw Error("must not create");
    }),
    /invalid_name/,
  );
});

test("identity refuses org-wide, incomplete, malformed and contradictory evidence without guessing", async () => {
  for (const change of [
    { ok: false, error: pair.botToken },
    { is_enterprise_install: true },
    { is_enterprise_install: "false" },
    { team_id: null },
    { team_id: "E123" },
    { user_id: "" },
    { bot_id: "U123" },
    { enterprise_id: "not-an-id" },
    { team_id: "T" + "A".repeat(64) },
  ]) {
    const client = fixture({ ...auth, ...change });
    await assert.rejects(identity([pair], "alpha", "first", client.makeClient));
    assert.equal(client.calls.length, 1);
  }
  for (const change of [
    { id: "BOTHER" },
    { user_id: "UOTHER" },
    { app_id: "" },
    { app_id: pair.appToken },
    { deleted: true },
    { deleted: "false" },
    { app_id: "A" + "B".repeat(64) },
  ]) {
    const client = fixture(auth, { ok: true, bot: { ...bot, ...change } });
    await assert.rejects(identity([pair], "alpha", "first", client.makeClient));
    assert.equal(client.calls.length, 2);
  }
  await assert.rejects(
    identity(
      [pair],
      "alpha",
      "first",
      fixture(auth, { ok: false, error: pair.botToken }).makeClient,
    ),
    /identity_lookup_rejected/,
  );
});

test("identity failures are fixed codes, never SDK messages or request details, and never retry", async () => {
  for (const [error, code] of [
    [
      new WebAPIPlatformError({ ok: false, error: "invalid_auth" }),
      "slack:invalid_auth",
    ],
    [
      new WebAPIPlatformError({ ok: false, error: "missing_scope" }),
      "slack:missing_scope",
    ],
    [
      new WebAPIPlatformError({ ok: false, error: "bot_not_found" }),
      "slack:bot_not_found",
    ],
    [
      new WebAPIPlatformError({ ok: false, error: "team_access_not_granted" }),
      "slack:team_access_not_granted",
    ],
    [
      new WebAPIPlatformError({ ok: false, error: "invalid_arguments" }),
      "slack:invalid_arguments",
    ],
    [
      new WebAPIPlatformError({ ok: false, error: pair.botToken }),
      "identity_lookup_unknown",
    ],
    [new WebAPIRateLimitedError(42), "identity_lookup_unknown"],
    [
      new Error(`timeout Authorization: Bearer ${pair.botToken}`),
      "identity_lookup_unknown",
    ],
  ] as const) {
    let count = 0;
    await assert.rejects(
      identity([pair], "alpha", "first", () => ({
        async apiCall() {
          count++;
          throw error;
        },
      })),
      { message: code },
    );
    assert.equal(count, 1);
  }
});

test("nested identity grammar, operation-scoped admission and real fd handoff never open Hobnob state", (t) => {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const temporary = mkdtempSync(join(tmpdir(), "hobnob-identity-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const home = join(temporary, "home"),
    checkout = join(temporary, "checkout"),
    caller = join(temporary, "caller");
  for (const path of [
    join(home, ".config/dls"),
    join(home, ".local/share/dls/extensions"),
    join(checkout, "dist/src"),
    join(temporary, "bin"),
    join(temporary, "share/probe"),
    join(caller, "libexec"),
  ])
    mkdirSync(path, { recursive: true });
  cpSync(join(repo, "dls"), join(checkout, "dls"), { recursive: true });
  cpSync(join(repo, "libexec"), join(checkout, "libexec"), { recursive: true });
  for (const file of [
    "identity-main.js",
    "identity.js",
    "credentials.js",
    "model.js",
  ])
    cpSync(join(repo, "dist/src", file), join(checkout, "dist/src", file));
  symlinkSync(join(repo, "node_modules"), join(checkout, "node_modules"));
  symlinkSync(
    join(checkout, "dls/commands"),
    join(temporary, "share/probe/commands"),
  );
  symlinkSync(
    join(checkout, "dls"),
    join(home, ".local/share/dls/extensions/hobnob"),
  );
  writeFileSync(join(checkout, "package.json"), '{"type":"module"}');
  writeFileSync(
    join(caller, "libexec/identity"),
    "print -r -- 'decoy'; exit 99\n",
  );
  const config = join(home, ".config/dls/config.zsh");
  const declarations = `dls_secrets[hobnob:serve:alpha/first/app]='Fake/Vault/Selected/app'
dls_secrets[hobnob:serve:alpha/first/bot]='Fake/Vault/Selected/bot'
dls_secrets[hobnob:identity:alpha/first/app]='Fake/Vault/Selected/app'
dls_secrets[hobnob:identity:alpha/first/bot]='Fake/Vault/Selected/bot'
dls_secrets[hobnob:identity:beta/second/app]='Fake/Vault/Other/app'
dls_secrets[hobnob:identity:beta/second/bot]='Fake/Vault/Other/bot'
`;
  writeFileSync(config, declarations);
  const env = {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CONFIG_HOME: join(home, "identity config"),
    XDG_STATE_HOME: join(home, "identity state"),
    XDG_CACHE_HOME: undefined,
    NODE_OPTIONS: "",
    NODE_PATH: "/not-trusted",
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    HTTPS_PROXY: "http://not-trusted.invalid",
    ZSHCTL_HELP_TEXT: "1",
    COLUMNS: "100",
  };
  const dls = process.env.DLS_SOURCE ?? join(repo, "../dls");
  const invoke = (command: string, args: string[]) =>
    spawnSync(command, args, {
      env,
      cwd: caller,
      encoding: "utf8",
      timeout: 15_000,
    });
  const help = invoke(join(dls, "bin/dls"), ["hobnob", "identity", "--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /RESIDENT ENGINE/);
  // Real zshctl parsing + DLS identity/resolver, but only a synthetic cached map.
  // No socket, provider, live DLS process or Slack transport is used.
  const probe = join(temporary, "bin/probe");
  writeFileSync(
    probe,
    `#!/usr/bin/env zshctl
typeset -gA _zshctl_options=() dls_secrets=() dls_files=() _dls_cache=()
typeset -ga _dls_masks=()
fpath=( '${dls}/share/dls/functions' $fpath )
autoload -Uz dls_ref dls_decode _dls_cache_require _dls_command_name
source '${dls}/share/dls/commands/serve/command.zsh'
source '${config}'
typeset _dls_source=snapshot
_dls_cache[Fake/Vault/Selected/app]='${Buffer.from(pair.appToken).toString("base64")}'
_dls_cache[Fake/Vault/Selected/bot]='${Buffer.from(pair.botToken).toString("base64")}'
_dls_cache[Fake/Vault/Other/app]='${Buffer.from("xapp-other-private").toString("base64")}'
_dls_cache[Fake/Vault/Other/bot]='${Buffer.from("xoxb-other-private").toString("base64")}'
function dls_fetch { print -ru2 'unexpected provider call'; return 99; }
function :args { eval "$(args -UC -bx h,help -- "$@")" }
function :execute { delegate "$@" }
function dls_execute {
    typeset REPLY
    typeset -A secret=()
    _dls_command_name
    [[ $REPLY = hobnob:identity ]] || return 96
    _dls_resolve_secrets "$REPLY" || return $?
    if [[ \${fixture_no_source:-0} = 1 ]]; then
        functions[:dls:hobnob:identity]=$functions[:dls:hobnob:identity]
    fi
    :dls:hobnob:identity "$@"
}
`,
    { mode: 0o700 },
  );
  const fakeSlack = (
    mode: "good" | "failure" | "after-auth",
  ) => `import { fstatSync, readFileSync } from 'node:fs';
export const authenticationFailure = () => null;
export function webClient(token) {
  if (token !== '${pair.botToken}') throw Error('wrong selected pair');
  try { fstatSync(3); throw Error('fd remains open'); } catch (error) { if (error.code !== 'EBADF') throw error; }
  if (readFileSync(0).length || process.env.NODE_PATH || process.env.NODE_TLS_REJECT_UNAUTHORIZED || process.env.HTTPS_PROXY || /selected-private|other-private/.test(JSON.stringify(process.argv)) || /xoxb-|xapp-/.test(JSON.stringify(process.env))) throw Error('unsafe handoff');
  let calls = 0;
  return { async apiCall(method, args) {
    if (${JSON.stringify(mode)} === 'failure') throw Error('Authorization: Bearer '+token);
    if (calls++ === 0 && method === 'auth.test' && JSON.stringify(args) === '{}') return ${JSON.stringify(auth)};
    if (${JSON.stringify(mode)} === 'after-auth') throw Error('Authorization: Bearer '+token);
    if (calls === 2 && method === 'bots.info' && args.bot === 'B123' && args.team_id === 'T123') return ${JSON.stringify({ ok: true, bot })};
    throw Error('unexpected method or argument');
  } };
}
`;
  const slack = join(checkout, "dist/src/slack.js");
  writeFileSync(slack, fakeSlack("good"));
  const run = (...args: string[]) =>
    invoke(probe, ["hobnob", "identity", ...args]);
  const good = run("alpha", "first");
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), expected);
  assert.equal(good.stderr, "");
  assert.equal(existsSync(join(home, ".local/state/hobnob")), false);
  assert.equal(existsSync(join(env.XDG_STATE_HOME, "hobnob")), false);
  assert.equal(readFileSync(config, "utf8"), declarations);
  for (const args of [
    [],
    ["alpha"],
    ["alpha", "first", "extra"],
    ["alpha/escape", "first"],
    ["alpha", "first\n"],
    ["alpha", "absent"],
    ["--method", "chat.postMessage"],
  ]) {
    const refused = run(...args);
    assert.notEqual(refused.status, 0, JSON.stringify(args));
    assert.equal(refused.stdout, "");
    assert.doesNotMatch(
      refused.stderr,
      /selected-private|other-private|unexpected provider|decoy/,
    );
  }
  for (const pattern of [
    /^dls_secrets\[hobnob:identity:alpha\/first\/bot\].*\n/m,
    /^dls_secrets\[hobnob:identity:.*\n/gm,
  ]) {
    writeFileSync(config, declarations.replace(pattern, ""));
    const refused = run("alpha", "first");
    assert.equal(refused.status, 78, refused.stderr);
    assert.equal(refused.stdout, "");
  }
  writeFileSync(config, declarations + "fixture_no_source=1\n");
  const noSource = run("alpha", "first");
  assert.equal(noSource.status, 70);
  assert.equal(noSource.stdout, "");
  assert.equal(noSource.stderr, "");
  writeFileSync(
    config,
    declarations.replace(
      "identity:alpha/first/bot]='Fake/Vault/Selected/bot'",
      "identity:alpha/first/bot]='Fake/Vault/Selected/app'",
    ),
  );
  const malformed = run("alpha", "first");
  assert.equal(malformed.status, 1);
  assert.equal(malformed.stdout, "");
  assert.equal(
    malformed.stderr,
    "hobnob identity: invalid_credential_record\n",
  );
  writeFileSync(config, declarations);
  for (const mode of ["failure", "after-auth"] as const) {
    writeFileSync(slack, fakeSlack(mode));
    const failed = run("alpha", "first");
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, "");
    assert.equal(failed.stderr, "hobnob identity: identity_lookup_unknown\n");
  }
  const extra = invoke(process.execPath, [
    join(checkout, "dist/src/identity-main.js"),
    "3",
    "alpha",
    "first",
    "chat.postMessage",
  ]);
  assert.equal(extra.status, 1);
  assert.equal(extra.stdout, "");
  assert.equal(extra.stderr, "hobnob identity: invalid_identity_arguments\n");
  const linkedEntry = join(temporary, "identity-entry.js");
  symlinkSync(join(checkout, "dist/src/identity-main.js"), linkedEntry);
  const linked = invoke(process.execPath, [linkedEntry]);
  assert.equal(linked.status, 1);
  assert.equal(linked.stdout, "");
  assert.equal(linked.stderr, "hobnob identity: invalid_identity_arguments\n");
  unlinkSync(join(checkout, "dist/src/identity-main.js"));
  const unbuilt = run("alpha", "first");
  assert.equal(unbuilt.status, 69);
  assert.equal(unbuilt.stdout, "");
  assert.match(unbuilt.stderr, /npm run build/);
  assert.equal(existsSync(join(home, ".local/state/hobnob")), false);
  assert.equal(existsSync(join(env.XDG_STATE_HOME, "hobnob")), false);
});
