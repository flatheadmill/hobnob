# desc
start Hobnob through its stable DLS secret handoff
# opt help
Display help for `hobnob serve`.
# man
## DESCRIPTION
Invoke the installed `dls hobnob serve` operation. The launcher waits
for the daemon and reports unexpected exit through its configured human attention
route. A deliberate stop does not restart residents. Review the stable extension
and `${XDG_CONFIG_HOME:-$HOME/.config}/hobnob/config.zsh` before installation;
this command does not install them
or request credentials. The operation receives only the complete
predeclared `dls_secrets` inventory loaded by DLS. Its keys are
`resident/engine/app` and `resident/engine/bot`; values come from 1Password through
the ordinary DLS synchronization and restart ceremony. Adding an application may
require config review, sync and DLS restart before restarting Hobnob. Ordinary
Hobnob builds require only a Hobnob restart, not another DLS review/restart. Stop
Hobnob and wait for its process to exit before rebuilding or changing dependencies.
State and sockets use `${XDG_STATE_HOME:-$HOME/.local/state}/hobnob`. XDG bases
must be absolute; empty, unset or relative values use the HOME-based default.
The DLS server's startup environment and participant shells must agree on state;
neither the launcher nor the participant client sources the configuration.
## OPTIONS
> options
