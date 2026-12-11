# Hobnob

Hobnob gives standing windows their own Slack identities. One local daemon owns
many residents, Slack applications and immutable workspace routes. Slack requests
become complete external documents delivered through Muster; ordinary commands
use each resident's bot identity.

The zshctl command tree sits over a foreground Node daemon, one private
participant socket and a separate local operator socket. DLS supplies the
predeclared, 1Password-backed `dls_secrets` map at startup. Development and acceptance
tests use synthetic credentials and fake Slack/Muster transports; installing the
stable secret-flow extension and verifying live Slack behavior are separate steps.

This is public reference and training source for a small cohort and deliberate
forks, not a general-user configuration or community-governance exercise. It uses
`${XDG_CONFIG_HOME:-$HOME/.config}/hobnob/config.zsh` and DLS concretely.
Someone who wants a different boundary should give Codex this source and make
that fork, rather than add a provider layer.

## Commands

```sh
hobnob manifest --slug resident --engine workspace
dls hobnob identity resident workspace
hobnob register --slug resident --engine workspace --team T123 --app A123 \
  --bot-user U123 --bot B123
hobnob serve
hobnob status

hobnob where --engine workspace
hobnob who --engine workspace --channel C123
hobnob read --engine workspace --channel C123 --thread 123.456
hobnob follow --engine workspace --channel C123
hobnob follow --engine workspace --channel C123 --thread 123.456
hobnob unfollow --engine workspace --channel C123
hobnob say --engine workspace --channel C123 --operation report-one < report.md
hobnob reply --item ITEM --operation answer-one < answer.md
hobnob reply --item ITEM --operation interim-one --interim < progress.md
hobnob dm --engine workspace --user U456 --operation direct-one < message.md
hobnob react --item ITEM --emoji eyes --operation reaction-one
hobnob unreact --item ITEM --emoji eyes --operation reaction-two
hobnob update --engine workspace --channel C123 --message 123.456 \
  --operation correction-one < corrected.md
hobnob delete --engine workspace --channel C123 --message 123.456 --operation remove-one
hobnob upload --engine workspace --channel C123 --operation upload-one picture.png
hobnob fetch --engine workspace --file F123 --output ./picture.png --operation fetch-one
hobnob share --engine workspace --file F123 --channel C123 --operation link-one
hobnob pending
hobnob pass --item ITEM
hobnob receipt --operation answer-one
hobnob hold --lineage resident --reason 'task boundary'
hobnob operator reopen --lineage resident --reason 'changed task' --selected NEW_ITEM
hobnob stop
```

`join`, `leave`, `follow`, `unfollow`, `pin`, `unpin`, `bookmark`, `unbookmark`,
`bookmarks`, `pins`, `file-info` and `open-dm` complete the ordinary participant
surface. Each command has local help. `share` posts an existing file's verified
Slack permalink; it does not grant new file permissions. `upload` completes and
shares newly transferred bytes. Global message search and administrative acts
are not bot capabilities offered by this program.

Participant commands infer the resident from `MUSTER_WINDOW_SLUG`. An explicit
`--slug` must agree. A route selector is required when multiple routes are
configured, even if one is disabled or disconnected. Item and operation addresses
keep their original route. `register` may run without a daemon and appends a
managed resident block to the existing Muster main-seat developer-instruction
file, preserving unrelated instructions. It does not fork or resume a session.
The next normal Muster settings/resume path consumes that file.

Output is JSON or NDJSON. A Slack-effecting command prints a durable prepared operation
record before its final result. Exit 0 means a successful read or confirmed
mutation, 1 a refusal/rejection, 3 positively known not submitted (including
Retry-After), and 4 unknown/unresolved. A local disconnect after only the prepared
record is unknown. Inspect that operation; do not invent a replacement key.

### Channel and thread attention

Ambient channels are quiet by default. `follow --channel C123` opts the selected
immutable route into new human messages in that public or private channel, both
roots and replies (including replies under roots never accepted by Hobnob).
`--thread 123.456` instead selects only that thread. Omission alone selects channel
scope: an empty or malformed thread is refused, not widened. Command results name
the scope. Following is a local subscription, not a Slack join or a visibility
grant; the engine must already have access.
It does not override shared-room attending-route selection or a delivery hold.

Human messages in a multi-person direct message (MPIM) address each participating
resident without a mention or follow, like a one-person DM. This includes file
shares and replies under unfollowed roots. Slack identifies these with
[`channel_type: mpim`](https://docs.slack.dev/reference/events/message.mpim/), not
the conversation ID prefix; private channels still require mention/follow policy.
Other residents' unmentioned bot replies and edits, Slackbot, authorless messages
and system notices remain quiet in MPIMs. Explicitly mentioned automated traffic
retains its existing budget; interactions retain their actor-based rules. Own-app
suppression, shared-room attending-route selection and delivery holds still apply. This does
not change one-person DM handling or the outbound `dm` command.

Channel subscriptions persist across restarts and begin at the local wall-clock
time of the first follow. Repeating follow is idempotent; unfollow/refollow starts
afresh. Recovery and edits compare the source message timestamp, not arrival or
edit time, against that boundary. This relies on a reasonably synchronized local
clock. Pre-upgrade channel rows without a start boundary retain their prior coverage.
Separate thread subscriptions are unchanged. There is no automatic historical
backfill on subscription and no promise of exhaustive channel coverage: recovery
reads bounded visible roots and at most 32 known threads per channel (newest root
timestamps first), and reports when that thread budget truncates coverage. Replies
missed during downtime in other threads are not discovered.

`unfollow --channel C123` removes only the channel subscription. Every accepted root
also establishes an automatic thread follow, and both these and explicit thread
follows survive channel unfollow. Automatic follows last seven quiet days, longer
while an obligation is open; explicit follows persist. `unfollow --thread ...`
removes only that thread subscription, not an overlapping channel follow. It is
not a thread mute. Neither form disposes accepted items or suppresses direct mentions,
DMs or interactions.

Ambient human eligibility requires an author and an ordinary message, file share,
thread broadcast or `/me` subtype, without bot/app identity or a bot profile.
An author matching a registered bot user verified in the same workspace is also
automated, even without bot metadata; another workspace or an unverified
registration is not sufficient evidence.
Slackbot, `bot_message`, unknown authors and system notices stay quiet. Directly
addressed automated traffic keeps the existing budget; the resident's own apps
remain suppressed. Slack documents the distinction between legacy bot subtypes and
current bot identity in its [bot-message reference](https://docs.slack.dev/reference/events/message/bot_message/).
An app using a human's user token without bot metadata cannot be distinguished from
that person here. No remote identity lookup runs before acknowledging events.

Attention accepted through channel policy has kind `channel`; an already-followed
thread has kind `followup`. Source documents include neutral `Channel visibility:
public`, `private` or `unknown` context from Slack's event channel type or recovery
conversation metadata. IDs do not establish visibility, and missing evidence stays
unknown. Visibility is not part of source revision identity, so live/history replay
does not manufacture another item or accepted fact.

## Reading the core

Start with `src/model.ts` for the address model. `src/intake.ts` normalizes source
snapshots and commits before invoking an envelope's acknowledgment. `src/store.ts`
owns transaction boundaries, dispositions and immutable terminal operation
outcomes. `src/operations.ts` owns the uncertainty between Slack submission and a
durable local receipt. `src/owner.ts` excludes a second daemon before recovery.
`test/core.test.ts` exercises the failure boundaries with real SQLite files and
fake transports.

An operation key is scoped to a resident. It fixes the immutable route, action,
destination, content and optional attention item. Conflicting reuse is refused.
The states are `known-not-submitted`, `submitting`, `confirmed`, `rejected` and
`unknown`. Recovery turns interrupted social submissions into unknown; it never resends
them. Uploads interrupted before the durable completion marker are positively
not shared and may be retried explicitly, retaining prior allocation IDs. A missing record does not establish non-submission. A positive matching
echo may confirm a submission before its HTTP response arrives. Interim replies
and reactions do not close an item.

Delivery has its own `delivering` marker. Restart retries interrupted dispatches
under the same item ID; it does not replay every previously delivered open item.
A definite pre-delivery refusal waits for correction rather than retrying forever;
after correcting the address, an operator can hold and selectively reopen the
affected items to authorize redelivery.
Reopening a hold can select no existing items when only future work should proceed.
It suppresses the old backlog and never lets a stale child completion dispose a
newly selected delivery.

SQLite commits use WAL, FULL synchronization and macOS full-flush pragmas. Store
data on a local filesystem that honors flush requests. The separate lifetime
lock must be acquired before opening the operational store and running recovery.
Durability cannot survive hardware that falsely acknowledges flushes.

Source bodies are bounded to 16 KiB of UTF-8 text and 16 attachment descriptions,
with explicit omissions. At most 10,000 bodies are retained. Bodies expire after
seven days, leaving an explicit gap for still-open work. Disposed item tombstones
remain for 30 days, longer when referenced by an operation. Muster/session copies
have their own retention. Automatic thread follows expire after seven quiet days
unless an obligation in that thread remains open;
explicit follows persist. Addressed automated traffic is limited to three items
per route and conversation per hour. Self echoes stay quiet across the resident's
applications. Unknown old-thread replies are outside bounded history recovery.

Holds are persistent loop brakes. They prevent new Hobnob dispatch and submission
markers, but cannot recall effects already in flight or stop unrelated Muster
producers. The separate operator command selects changed work for release;
sharing a Unix account is not a security sandbox.

Material facts have stable owner/kind/subject/revision IDs and commit alongside
operational state. `src/ledger.ts` projects them through Easement's existing
`log/write` protocol. A local marker records an attempted send, not a delivery
receipt: Easement may shed load, and a crash can repeat a stable fact ID. The
operation key and immutable receipt correlate CLI output and that projection
without creating a second authority. File paths occupy `where`, never `whom`.
Progress, chunks, connection churn and normal attempts do not create facts.

## Development

Requires Node 24.8 or later, npm, Zsh and zshctl. Dependencies are pinned in the
lockfile. Stop Hobnob and wait for actual process exit before rebuilding, running
`npm test` (which rebuilds), or replacing dependencies.

```sh
npm ci --ignore-scripts
npm test
npm run check
git diff --check
```

The tests require no Slack credentials or running Muster service. Node currently
labels its SQLite API experimental. SDK integration must preserve the raw Socket
Mode acknowledgment boundary; ordinary Bolt middleware acknowledges too early.
The stable-launch fixture reads the neighboring DLS checkout's static resolver
(or `DLS_SOURCE`) with synthetic cached values; it never starts a broker or
contacts 1Password. This seam is compatible with DLS before the experimental
application-snapshot helpers.

`src/connections.ts` owns per-app verification and the one raw ingestion callback.
`src/slack.ts` classifies remote evidence without exposing SDK errors.
`src/files.ts` owns upload phases and recoverable local file publication.
`src/runtime.ts` owns startup and shutdown; `src/commands.ts` owns the classified
participant grammar. `src/acts.ts` is the method/bot-scope map used by the manifest.
The scope references are Slack's method pages, including
[postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/),
[file completion](https://docs.slack.dev/reference/methods/files.completeUploadExternal/)
and [bookmarks](https://docs.slack.dev/reference/scopes/bookmarks.write/).

## Configuration and stable secret flow

DLS is a collaboration speed bump and the exact secret inventory, not a Hobnob
release-auditing system or a hardened vault. Review the small checked-in `dls/`
extension together with `${XDG_CONFIG_HOME:-$HOME/.config}/hobnob/config.zsh`.
The inventory tells the cohort which grants to revoke/rotate after compromise.
DLS intentionally trusts the
Hobnob implementation launched at the checkout's stable path; it does not attest
compiled bytes or dependencies.

Create `${XDG_CONFIG_HOME:-$HOME/.config}/hobnob/` with mode 0700 and its
`config.zsh` with mode 0600, using
`config/config.example.zsh` as the starting point. Preserve an existing file and
other DLS declarations. This is cohort-owned, sourced Zsh, not a parsed data format.
It contains the attention destination, observational ledger endpoint and exact
1Password references; never token values. The public daemon and participant
commands use `${XDG_STATE_HOME:-$HOME/.local/state}/hobnob` for SQLite, owner state
and both sockets. Empty/unset XDG bases use the defaults; relative values are
invalid and ignored, also falling back to HOME rather than the working directory,
as specified by the [XDG rules](https://specifications.freedesktop.org/basedir/latest/).
The internal Node client retains its
explicit `--state` override; the public command grammar does not offer it.

```zsh
typeset -gA hobnob=(
    attention easement
    ledger ws://127.0.0.1:6502
)
dls_secrets[hobnob:serve:resident/workspace/app]='ACCOUNT/VAULT/Hobnob resident/app-token'
dls_secrets[hobnob:serve:resident/workspace/bot]='ACCOUNT/VAULT/Hobnob resident/bot-token'
dls_secrets[hobnob:identity:resident/workspace/app]='ACCOUNT/VAULT/Hobnob resident/app-token'
dls_secrets[hobnob:identity:resident/workspace/bot]='ACCOUNT/VAULT/Hobnob resident/bot-token'
```

Replace the resident, engine and reference placeholders with this cohort's exact
inventory. An empty `hobnob[ledger]` disables projection. Each operation has its own
declarations: identity does not inherit serve's authority. The repeated references
record both flows; DLS sync deduplicates provider reads by reference. The operation
names are `hobnob:serve` and `hobnob:identity`, supplied by zshctl's corresponding
`:execute:` frames. DLS splits declaration keys at the **last** colon.
Add this reviewed line to the existing
`~/.config/dls/config.zsh` without replacing its other contents:

```zsh
source "${${XDG_CONFIG_HOME:#[^/]*}:-$HOME/.config}/hobnob/config.zsh" || exit 78
```

This Zsh expression ignores a relative XDG_CONFIG_HOME. It does not search the
old `~/.hobnob/config.zsh` or any second inventory. DLS still locates its own
configuration at the literal `~/.config/dls/config.zsh`; that dependency's path
is not relocated by this Hobnob change.

DLS sources the file in **every new DLS process**, including help, status, stop
and unrelated operations. With this fail-closed bridge, a missing or broken cohort
file makes all of them exit 78; an already-running server is unaffected. Restore
or fix the file, or remove the bridge, to recover command access. Do not edit it
mid-command expecting an isolated Hobnob change.

A running server keeps its startup values; neither the operation nor the Hobnob
launcher re-reads the file. Config edits require
review, synchronization when secrets change, and DLS restart before restarting
Hobnob. DLS's current status checks command-source drift, not sourced configuration
drift. `hobnob status` reports the running generation's admitted attention and
ledger settings, not whatever is now on disk. The participant CLI does not source
this file and never receives the secret inventory.

Do not set XDG bases in the cohort configuration. Set them, if at all, only in
the environment that starts DLS and in resident shells. The client never sources
that file, and XDG_CONFIG_HOME already selected it before sourcing begins.
DLS requests do not transfer
the caller's environment: a running DLS server keeps its startup state base.
Different HOME/XDG_STATE_HOME settings can select different stores; in particular,
`register` can create a fresh store before any daemon runs. Registration output
and runtime status include `stateDirectory`; compare it with the intended store
before proceeding. Status reaches only the socket selected by the client's own
environment: a mismatch can appear as no daemon, not a different stateDirectory.
A base change never automatically migrates or merges state.
Keep socket paths short enough for the host's Unix socket limit (on macOS, under
104 UTF-8 bytes including `participant.socket`). Overlong paths fail; there is no
automatic alternate socket directory.

Hobnob has no separate XDG data/cache directory. Its `.hobnob-*.tmp` files stage
artifact publication beside a destination and are unrelated to configuration.
The current DLS/zshctl extension installer and discovery still use the literal
`~/.local/share/dls/extensions`, not XDG_DATA_HOME. Leave that link in place; this
change does not migrate dependency-owned directories or Athenaeum documents.

The first local setup assumes DLS already uses its ordinary encrypted snapshot
source. Source mode, recipient and synchronization remain DLS's own reviewed setup;
Hobnob does not replace them. App and bot tokens are created in Slack and kept in
1Password. This path accepts non-rotating `xapp-` and `xoxb-` pairs, not user OAuth
credentials. There is no token-import command, opaque custody record, admission
hook, application-snapshot API or second inventory.

After reviewing the extension and configuration, link the stable directory once
from this checkout:

```sh
dls extend link "$PWD/dls"
```

Use the normal human-authorized `dls sync`, `dls stop` (if running) and `dls serve`
ceremony to load the declared inventory. Then `hobnob serve` invokes the nested
`dls hobnob serve` command. The extension takes no arguments and derives the
checkout from its own source path, resolving the extension symlink—not the caller's
working directory. It writes the complete counted map with plain `print`/`printf`
into a pipe, duplicates the read end onto fd 3, disconnects stdin, and launches
`libexec/serve` with only the allowlisted HOME/PATH/TMPDIR/XDG environment and
already-admitted non-secret settings. Tokens never enter argv, child environments
or plaintext files. DLS's ordinary scalar masking remains in effect.

The Hobnob-owned launcher selects this checkout's built entry point and Node from
the DLS server's PATH admitted at startup, not the caller's PATH. It waits for the
foreground daemon and reports launch failure or unexpected exit through Muster.
It never reads the credential pipe and closes its copy before invoking Muster.
Node validates complete pairs, unique keys, token shapes and the 64-pair/1-MiB
bounds, then closes fd 3 before creating children. Missing loaded values refuse
admission rather than triggering provider access. Normal missing-build, malformed
configuration and process errors remain errors; there is no SHA or source-review
gate and no generated release directory.

### Identity before registration

After DLS has admitted the reviewed identity operation and declarations, run
`dls hobnob identity RESIDENT ENGINE`. The server validates both non-secret names
and passes only their complete pair over fd 3 to the checkout-owned one-shot
utility. It closes that descriptor before creating a client, sends only the bot
token to [auth.test](https://docs.slack.dev/reference/methods/auth.test/), then uses
the returned bot/workspace IDs with
[bots.info](https://docs.slack.dev/reference/methods/bots.info/). The latter requires
`users:read`, already included in Hobnob's manifest. No daemon or registration is
needed, and no operational state, instructions or ledger facts are written.

Success is one JSON record, at most 1024 bytes. It contains `slug`, `engine`,
`team`, `app`, `bot-user`, `bot`, `enterprise`, `installation-team` and
`enterprise-install`, plus a `verification` object. IDs are bounded and
cross-checked; names, URLs, raw responses, tokens and SDK errors are not printed.
Check the returned team/app against the intended installation before registering.
Pass a non-null `enterprise` to `register --enterprise`; omit that flag for null.
This workspace-only setup reports `enterprise-install: false`: do not pass the
boolean `--enterprise-install` flag. Org-wide or incomplete identities are refused,
not inferred. Lookup failures print no partial record, use fixed error codes and
do not retry. `identity_lookup_unknown` means the read could not be established,
not that a Slack mutation occurred.

`verification.botToken` names the two identity reads; `verification.appToken` is
`shape-checked-not-verified`. The app token is not sent during setup and its
pairing is not proved here. The daemon's existing Socket Mode hello remains that
proof. This is not token extraction, an arbitrary Slack-method interface or a
generated runtime. Adding this operation requires extension/config review and a
DLS restart; identical references already in the snapshot need no new sync.

## Build and process lifecycle

For a code/dependency update, **stop Hobnob and wait for its actual foreground
process to exit**, then build and start it again:

```sh
hobnob stop
# Wait for the earlier `hobnob serve` invocation to return after its drain.
npm ci --ignore-scripts # when dependencies need installing/replacing
npm run build
hobnob serve
```

The stop acknowledgment means stopping, not exited. Shutdown drains active work
for up to 30 seconds and leaves unfinished markers recoverable. Do not delete or
replace `dist/` or dependencies underneath that process. A failed build removes
its disposable output; a successful build clears stale compiled entry points.
Tests also rebuild. DLS remains running throughout ordinary code changes: no
extension regeneration, hash review, inventory copy or DLS restart is involved.
Changes to the stable secret-flow extension or cohort config require their own
review/DLS restart; changing inventory alone does not require a Hobnob rebuild.

`dls stop` stops future admission, not already-admitted Hobnob processes. Stop
Hobnob separately when replacing credentials. The running generation keeps its
original admitted map and immutable Slack routes. Status reports generation,
PID, start time, admitted launch settings, engine admission/verification and Slack
identities. It does not inspect 1Password or claim to detect rotation or attest a
code version. Blank foreground liveness writes let a departed DLS reader trigger
a safe drain and unexpected-exit attention. A deliberate stop does not restart
residents.

### Migrating the former configuration path

1. Confirm the HOME and chosen XDG bases in the DLS-start shell and resident
   shells. With XDG_STATE_HOME empty/unset, state remains in
   `~/.local/state/hobnob`; only configuration moves. Record the old daemon's PID,
   socket and admitted settings before changing anything.
2. Stop Hobnob using the old environment/path and wait for its actual process to
   exit. Quiesce registration and other state writers before any move. Stop DLS
   using its existing socket environment and wait for that process too; stopping
   DLS alone does not stop already-admitted Hobnob. Do not start a second daemon
   against an empty new store while the old one remains alive.
3. Create the chosen `hobnob` configuration directory with mode 0700. Copy
   `~/.hobnob/config.zsh` to its new `config.zsh` with mode 0600, refusing an
   existing destination rather than overwriting it. Verify byte identity with
   `cmp` before replacing only the Hobnob bridge in `~/.config/dls/config.zsh`
   with the reviewed line above. Preserve unrelated declarations and file mode.
   Keep the old configuration for rollback until validation succeeds.
4. Only if the state base changes, move the **whole stopped state directory** to
   the absent destination, preferably by same-filesystem rename. Preserve owner
   state, receipts, modes and any SQLite WAL/SHM companions; never merge stores,
   copy only state.sqlite or delete journal files to make the move work. No move
   is required when the resolved old and new directories agree.
5. Build the reviewed code while Hobnob is stopped. Review the changed extension,
   new configuration and bridge. Start DLS under the chosen environment, then
   `hobnob serve`. Unchanged secret references need no new sync merely because a
   file moved. DLS's own socket selection remains DLS's existing configuration,
   DLS_SOCKET/XDG_RUNTIME_DIR or HOME fallback, not XDG_STATE_HOME.
6. From a resident shell with the same state base, check `hobnob status` for the
   intended `stateDirectory`, socket, existing routes, admitted settings and ready
   engines. Check an existing operation with `hobnob receipt --operation KEY`.
   If status cannot connect, check the environment/path before assuming the daemon
   is absent. Verify live receipt/delivery before retiring only the old
   `~/.hobnob/config.zsh` and its directory if empty. Do not remove unrelated files
   or `.hobnob-*.tmp` artifact stages. If validation fails, stop the new processes
   before restoring the old bridge/environment and whole state location.

Socket retries remain separate from social-submission retries. Temporary
verification failures retry locally; matching envelopes remain unacknowledged
until the installation is ready. Reconnect status is visible and another bounded
history sweep follows readiness.

## First application ceremony

Start with one resident, one internal Slack application and one workspace.

1. Run `hobnob manifest --slug resident --engine workspace` from the intended
   window or an operator terminal. Create the app in the chosen workspace from
   that manifest. The application and bot use the resident's human-facing name;
   Hobnob remains plumbing and does not decorate either name. Its
   `features.app_home` settings enable a writable Messages tab so the resident
   can receive direct messages and become an ordinary DM target.
   Enable Socket Mode and install the app. Create an app-level token with
   `connections:write` and retain the installation's bot token. See Slack's
   [Socket Mode setup](https://docs.slack.dev/tools/python-slack-sdk/socket-mode/index.html).
2. Save both tokens in the intended 1Password item. Put only its references and
   resident/engine keys in both the serve and identity declarations above.
3. Build Hobnob, review `dls/` and the XDG Hobnob `config.zsh`, link the stable extension,
   then synchronize and restart DLS in the trusted terminal. No ad hoc token read
   or secret-bearing shell command is needed for registration.
4. Run `dls hobnob identity resident workspace`. Check the returned team and app
   against the intended installation. Use the returned IDs in
   `hobnob register --slug resident --engine workspace --team T...`
   `--app A... --bot-user U... --bot B...`, adding `--enterprise E...` when present.
   Registration preserves the existing main-seat instructions and adds the
   resident participation block. It is still unverified until daemon startup.
5. Choose the foreground process home and configured attention destination, run
   `hobnob serve`, then check `hobnob status`: the engine must be admitted and ready, with the expected
   app/workspace/bot identity. Invite it into a test channel, mention it and send
   it a DM. Verify the complete Muster document, ordinary inbox nudge, resident
   response and durable receipt before expanding to more applications.

For another app, declare both flows, sync any new references and restart DLS,
run identity, register, then restart Hobnob. Identity alone does not require a
Hobnob restart or a running daemon.

## Process home and live acceptance

The daemon is a local foreground process with no service-manager dependency. DLS
hands it the inherited startup pipe; its launcher waits, reports unexpected exit
and honors deliberate stop. Keep SQLite on local disk. Hosting elsewhere is a
future replacement of this plain process/credential boundary, not an abstraction
in this implementation.

Live acceptance must separately verify app/bot token pairing, Slack hello and
connection refresh, current bot permissions, real file sharing, own-message
metadata visibility and the registered main seat's initiative after a Muster
nudge. The positive metadata reconciliation path is fake-tested; lack of a live
echo is never treated as failure. Recovery is bounded to seven days of visible
roots, at most 100 conversations, 32 known threads per conversation, four pages
per address and 128 pages per engine. It reports interruption and incomplete
coverage rather than claiming a complete Slack archive. File requests allow up
to five minutes for each bounded 50 MiB transfer. Verify Slack's acceptance of the
streamed upload Content-Length and whether private download URLs redirect; the
implementation refuses redirects so a bearer credential cannot follow one.
An unresolved publication whose destination was moved or changed stays unknown;
its retained staging link can require operator cleanup. No bounded search proves
that a remote publication did not happen.
