# desc
start the reviewed foreground DLS operation
# opt help
Display help for `hobnob serve`.
# man
## DESCRIPTION
Invoke the installed, reviewed `dls hobnob-serve` operation. The launcher waits
for the daemon and reports unexpected exit through its configured human attention
route. A deliberate stop does not restart residents. Source drift refuses startup.
Prepare and review the DLS extension before installation; this command does not
install it or request credentials. The operation receives only the complete
predeclared `dls_secrets` inventory loaded by DLS. Its keys are
`resident/engine/app` and `resident/engine/bot`; values come from 1Password through
the ordinary DLS synchronization and restart ceremony. Adding an application may
require DLS config, sync and restart before restarting Hobnob.
## OPTIONS
> options
