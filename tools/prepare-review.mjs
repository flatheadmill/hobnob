// Build a review candidate, never install it or restart a live broker. The DLS
// operation pins this manifest's hash and checks every runtime/dependency byte
// before passing admitted credentials to Node. DLS pins the shell, not its
// transitive JS imports; its static map is already present in the command island.
import { createHash } from "node:crypto";
import {
  readdirSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  realpathSync,
  copyFileSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), ".."));
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
if (process.argv.length !== 2)
  throw Error("usage: node tools/prepare-review.mjs");
const files = ["package.json", "package-lock.json"];
function collect(directory) {
  for (const entry of readdirSync(join(root, directory), {
    withFileTypes: true,
  })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      if (directory === "node_modules/.bin") continue;
      throw Error("runtime symlink requires explicit review");
    }
    if (entry.isDirectory()) collect(path);
    else if (entry.isFile()) {
      if (/[\r\n\\]/.test(path)) throw Error("unsupported runtime filename");
      files.push(path);
    }
  }
}
collect("dist");
collect("node_modules");
const manifest = files
  .sort()
  .map((file) => `${sha(readFileSync(join(root, file)))}  ${file}\n`)
  .join("");
const directory = join(root, ".review");
mkdirSync(join(directory, "dls/commands/hobnob-serve"), { recursive: true });
writeFileSync(
  join(directory, "dls/dls.extension.zsh"),
  "extend[link_as]=hobnob-runtime\n",
);
writeFileSync(join(directory, "runtime.sha256"), manifest);
const digest = sha(manifest);
const release = join(directory, "releases", digest);
if (!existsSync(release)) {
  mkdirSync(release, { recursive: true, mode: 0o700 });
  for (const file of files) {
    mkdirSync(dirname(join(release, file)), { recursive: true });
    copyFileSync(join(root, file), join(release, file));
    chmodSync(join(release, file), 0o444);
  }
  function seal(path) {
    for (const entry of readdirSync(path, { withFileTypes: true }))
      if (entry.isDirectory()) seal(join(path, entry.name));
    chmodSync(path, 0o555);
  }
  seal(release);
}
// Invoke the same unconditional verifier CLI used by DLS. Importing a guarded
// CLI risks a silent success when argv and import.meta.url spell a symlink path
// differently. Nonzero, signal or spawn failure all refuse this candidate.
const verified = spawnSync(
  process.execPath,
  [
    join(root, "tools/verify-release.mjs"),
    release,
    join(directory, "runtime.sha256"),
  ],
  { stdio: "inherit" },
);
if (verified.error || verified.status !== 0)
  throw Error("release verification failed; refuse overwrite");
const verifier = join(directory, "verify-release.mjs");
copyFileSync(join(root, "tools/verify-release.mjs"), verifier);
const verifierDigest = sha(readFileSync(verifier));
const state =
  process.env.HOBNOB_STATE ?? join(process.env.HOME, ".local/state/hobnob");
const attention = process.env.HOBNOB_ATTENTION_SLUG;
const ledger = process.env.HOBNOB_LEDGER_URL ?? "ws://127.0.0.1:6502";
const node = realpathSync(process.execPath);
const environment = [
  "HOME",
  "PATH",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
]
  .filter((key) => process.env[key])
  .map((key) => quote(`${key}=${process.env[key]}`))
  .join(" ");
if (!attention || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(attention))
  throw Error(
    "set HOBNOB_ATTENTION_SLUG to the intended human-attention window before preparing review",
  );
const command = `function :help:hobnob-serve { help='# desc -- run the reviewed Hobnob daemon' }
function :args:hobnob-serve { eval "$(args -bx h,help -- \"$@\")" }
function :execute:hobnob-serve { (( $# == 0 )) || return 64; dls_execute "$@" }
function :dls:hobnob-serve {
    emulate -L zsh -o pipefail -o no_bgnice
    (( $# == 0 )) || return 64
    (( \${#secret} > 0 && \${#secret} <= 128 )) || return 78
    # Verification runs in the command island, not the broker's synchronous
    # admission hook. No opaque token-custody flush or provider call is needed.
    # Verify the manifest itself before trusting the paths or hashes it declares.
    typeset expected=${quote(digest)} actual
    actual=$(command /usr/bin/shasum -a 256 < ${quote(join(directory, "runtime.sha256"))}) || return 69
    [[ \${actual%% *} = $expected ]] || return 69
    actual=$(command /usr/bin/shasum -a 256 < ${quote(verifier)}) || return 69
    [[ \${actual%% *} = ${quote(verifierDigest)} ]] || return 69
    command /usr/bin/env -i ${environment} ${quote(node)} ${quote(verifier)} ${quote(release)} ${quote(join(directory, "runtime.sha256"))} || return 69
    # The builtin writes into a pipe. No here-string, plaintext file, argv or
    # environment secret survives. Node closes fd 3 before spawning Muster.
    {
        builtin print -r -- "HOBNOB-CREDENTIALS 1 \${#secret}"
        typeset key
        for key in \${(ok)secret}; do
            builtin printf '%s\\t%s\\n' "$key" "$secret[$key]"
        done
    } | (
        # Duplicate only after the pipeline has installed stdin. Combining the
        # descriptor swap with the pipeline command's redirects can duplicate
        # /dev/null under Zsh's multio setup instead of the admission pipe.
        exec 3<&0 < /dev/null
        exec /usr/bin/env -i ${environment} ${quote(node)} ${quote(join(release, "dist/src/serve.js"))} 3 ${quote(state)} ${quote(digest)} ${quote(ledger)}
    )
    integer result=$?
    if (( result )); then
        command muster tap --slug ${quote(attention)} 'Hobnob exited unexpectedly; inspect its local status before restarting.' >/dev/null 2>&1
    fi
    return $result
}
`;
writeFileSync(
  join(directory, "dls/commands/hobnob-serve/command.zsh"),
  command,
);
process.stdout.write(
  JSON.stringify({
    manifest: join(directory, "runtime.sha256"),
    release,
    sha256: digest,
    operation: join(directory, "dls/commands/hobnob-serve/command.zsh"),
    state,
    attention,
    installed: false,
  }) + "\n",
);
