# Hobnob

Hobnob gives standing windows their own Slack identities. One local daemon owns
many residents, Slack applications and immutable workspace routes. Slack requests
become complete external documents delivered through Muster; ordinary commands
use each resident's bot identity.

The zshctl command tree sits over a foreground Node daemon, one private
participant socket and a separate local operator socket. DLS admits the startup
credential snapshot. Development and acceptance tests use synthetic credentials
and fake Slack/Muster transports; installing the reviewed operation and verifying
live Slack behavior are separate steps.

## Commands

```sh
hobnob manifest --slug resident --engine workspace
hobnob register --slug resident --engine workspace --team T123 --app A123 \
  --bot-user U123 --bot B123
dls import hobnob --slug resident --engine workspace
hobnob serve
hobnob status

hobnob where --engine workspace
hobnob who --engine workspace --channel C123
hobnob read --engine workspace --channel C123 --thread 123.456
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

Output is JSON or NDJSON. A mutating command prints a durable prepared operation
record before its final result. Exit 0 means a successful read or confirmed
mutation, 1 a refusal/rejection, 3 positively known not submitted (including
Retry-After), and 4 unknown/unresolved. A local disconnect after only the prepared
record is unknown. Inspect that operation; do not invent a replacement key.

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

Requires Node 24.8 or later, npm and zshctl. The reviewed DLS operation also uses
Zsh, jq, base64 and shasum. Dependencies are pinned in the lockfile.

```sh
npm ci --ignore-scripts
npm test
npm run check
git diff --check
```

The tests require no Slack credentials or running Muster service. Node currently
labels its SQLite API experimental. SDK integration must preserve the raw Socket
Mode acknowledgment boundary; ordinary Bolt middleware acknowledges too early.

`src/connections.ts` owns per-app verification and the one raw ingestion callback.
`src/slack.ts` classifies remote evidence without exposing SDK errors.
`src/files.ts` owns upload phases and recoverable local file publication.
`src/runtime.ts` owns startup and shutdown; `src/commands.ts` owns the classified
participant grammar. `src/acts.ts` is the method/bot-scope map used by the manifest.
The scope references are Slack's method pages, including
[postMessage](https://docs.slack.dev/reference/methods/chat.postMessage/),
[file completion](https://docs.slack.dev/reference/methods/files.completeUploadExternal/)
and [bookmarks](https://docs.slack.dev/reference/scopes/bookmarks.write/).

## Review and startup

The DLS installation needs the application startup admission helpers
`dls_token_snapshot` and `dls_admit_snapshot`. They are mutually exclusive with
selected-record renewal and bound the application snapshot to 64 records and
1 MiB. The Hobnob extension validates each record, and the daemon verifies its
Slack identity before readiness. Normal command sockets do not carry credentials.

Prepare dependencies and compiled source before handling credentials:

```sh
npm ci --ignore-scripts
npm run build
HOBNOB_ATTENTION_SLUG=resident node tools/prepare-review.mjs
```

This copies compiled runtime and dependency bytes into a read-only release under
`.review/releases/<digest>/` and writes a candidate DLS shell operation containing
the complete inventory's expected hash. Admission rejects changed, missing or
added files and symlinks. A working-tree rebuild cannot mix a running generation's
imports. Review the source, copied release, generated operation, state path,
attention destination and observational ledger endpoint (`HOBNOB_LEDGER_URL`,
default `ws://127.0.0.1:6502`).
Only after that review, link `dls/` and `.review/dls/` as DLS extensions using
`dls extend link PATH`, then perform the normal reviewed DLS restart. Nothing in
the preparation command installs an extension or restarts a service. Regenerating
or editing reviewed code requires renewed review and a DLS restart.

`dls import hobnob` reads two tokens without echo in the foreground and submits
one opaque custody record through DLS's existing confidential pipe. The next
Hobnob start receives one bounded inherited pipe and closes it before spawning
Muster. The launcher starts Node with only reviewed HOME, PATH, TMPDIR and XDG
configuration/state variables. Node options, TLS overrides and proxy variables
are excluded. Hashes and the exact file inventory are checked before admission.
Read-only release permissions prevent accidental rebuilds, not deliberate
same-user rewriting between verification and use.

Later imports write a non-secret generation marker. `status` reports new routes
and changed credential generations as pending restart. A deliberate Hobnob
stop/start admits the new set without changing the launcher or restarting DLS.
The running generation keeps its original credentials and immutable routes.
Socket connection retries are separate from social submission retries. Temporary
verification failures retry locally; matching envelopes remain unacknowledged
until the registered installation is ready. Reconnect status is visible and
another bounded history sweep follows readiness.

`hobnob stop` uses the separate operator socket. It stops new requests and drains
active work for up to 30 seconds before terminating, leaving unfinished markers
for recovery. It does not restart itself. `dls stop` stops future admission and
does not stop already-admitted commands. Blank foreground pipe liveness writes
allow a departed DLS reader to trigger a safe drain and unexpected exit, so the
reviewed wrapper reports it through the configured attention route.

## Process home and live acceptance

The daemon has no service-manager dependency. A native process is the direct fit
for DLS's inherited startup pipe, local control sockets and host-side Muster.
A VM deployment needs a reviewed confidential host-to-guest startup stream,
credentialless control forwarding, and a host-side Muster delivery/attention
bridge. Keep SQLite on the guest's local disk rather than a host shared/synced
folder. The foreground owner must still wait, report unexpected exit and honor a
deliberate stop. Merely putting Node in a VM does not supply those boundaries.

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
