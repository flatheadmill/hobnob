# desc
read the selected bot identity for Hobnob registration
# arg -- <RESIDENT> <ENGINE>
# opt help
Display help for `dls hobnob identity`.
# man
## DESCRIPTION
Use `dls hobnob identity RESIDENT ENGINE` with both non-secret selectors.

Read one explicitly declared complete app/bot pair through the private inherited
pipe. The operation has its own `hobnob:identity:resident/engine/app` and `/bot`
declarations in `${XDG_CONFIG_HOME:-$HOME/.config}/hobnob/config.zsh`, using the
same references as `hobnob:serve`. Empty, unset or relative XDG bases use the
HOME-based default.
It never reads another operation's inventory or accesses 1Password itself.

Only the selected bot token is sent to Slack, for `auth.test` then `bots.info`
(`users:read`, already in Hobnob's manifest). Output is one bounded JSON record
with registration flag names and verification evidence. Check its team and app
against the intended installation before using `hobnob register`. No state,
instructions, ledger facts or Slack content are written; no daemon is required.

The app token is shape-checked, not verified or paired: daemon startup still
requires its matching Socket Mode hello. Org-wide tokens and incomplete or
inconsistent identities are refused. A workspace's enterprise ID is retained
when present; pass it to registration too. On failure there is no partial record,
only a nonzero exit and a fixed error code. Identity lookups are not retried.

Review the extension and declarations and restart DLS before first use. Sync is
needed if the references are not already in its snapshot. Ordinary Hobnob builds
do not require DLS review or restart. No token flags or arbitrary API methods.
## OPTIONS
> options
