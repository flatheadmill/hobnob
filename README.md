# Hobnob

Hobnob gives standing windows their own Slack identities. One local daemon owns
many residents, Slack applications and immutable workspace routes. Slack requests
become complete external documents delivered through Muster; ordinary commands
use each resident's bot identity.

The implementation is in progress. The first core contains durable routes,
attention items, delivery holds and outbound operation receipts. It does not yet
start a service or connect to Slack.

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
`unknown`. Recovery turns interrupted submissions into unknown; it never resends
them. A missing record does not establish non-submission. A positive matching
echo may confirm a submission before its HTTP response arrives. Interim replies
and reactions do not close an item.

Delivery has its own `delivering` marker. Restart retries interrupted dispatches
under the same item ID; it does not replay every previously delivered open item.
A definite pre-delivery refusal waits for correction rather than retrying forever.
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
have their own retention. Automatic thread follows expire after seven quiet days;
explicit follows persist. Addressed automated traffic is limited to three items
per route and conversation per hour. Self echoes stay quiet across the resident's
applications. Unknown old-thread replies are outside bounded history recovery.

Holds are persistent loop brakes. They prevent new Hobnob dispatch and submission
markers, but cannot recall effects already in flight or stop unrelated Muster
producers. A separate operator command will select changed work for release;
sharing a Unix account is not a security sandbox.

Material facts have stable owner/kind/subject/revision IDs and commit alongside
operational state. They are intended for observational projection, not as a second
transaction store. Progress, chunks, connection churn and normal attempts do not
create facts.

## Development

Requires Node 24.8 or later and npm. Dependencies are pinned in the lockfile.

```sh
npm ci --ignore-scripts
npm test
npm run check
git diff --check
```

The tests require no Slack credentials or running Muster service. Node currently
labels its SQLite API experimental. SDK integration must preserve the raw Socket
Mode acknowledgment boundary; ordinary Bolt middleware acknowledges too early.
