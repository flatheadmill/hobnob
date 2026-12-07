# desc
record an unverified route and resident instructions
# opt help
Display help for `hobnob register`.
# opt slug
Resident window; must agree with MUSTER_WINDOW_SLUG.
# opt engine
Configured engine alias; required when the destination is ambiguous.
# opt team
Set team.
# opt app
Set app.
# opt bot-user
Set bot user.
# opt bot
Set bot.
# opt enterprise
Set enterprise.
# opt installation-team
Set installation team.
# opt lineage
Set lineage.
# opt instructions
Main-seat developer-instruction file; preserve its other content.
# opt enterprise-install
Set enterprise install.
# man
## DESCRIPTION
Record an unverified route and resident instructions. Output is exact JSON records.
Obtain team, app, bot-user and bot IDs with `dls hobnob identity RESIDENT ENGINE`
after reviewing its separate DLS declarations. Compare team/app with the intended
installation, and retain a non-null enterprise ID with `--enterprise`. Identity
does not prove app-token pairing; daemon startup must still verify Socket Mode
hello. Neither command reads tokens from 1Password directly.
## OPTIONS
> options
