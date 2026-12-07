# desc
pass the declared credentials to the foreground Hobnob process
# opt help
Display help for `dls hobnob serve`.
# man
## DESCRIPTION
The DLS operation is `hobnob:serve`. Its exact inventory is declared under
`dls_secrets[hobnob:serve:resident/engine/app]` and `/bot` in
`~/.hobnob/config.zsh`, sourced by DLS's configuration in every new DLS process.
The running server retains the values it admitted at startup. With the documented
`source ... || exit 78` bridge, a missing or broken cohort file blocks all new DLS
commands, including stop and unrelated operations; fix or restore the file, or
remove the bridge, before proceeding.

The operation takes no arguments. It writes the complete counted secret map
through a pipe inherited as fd 3 by this checkout's `libexec/serve`. Secret values
do not travel in argv, environment variables or plaintext files. Configuration
and secret-flow edits require review and DLS restart; ordinary Hobnob code changes
do not. DLS trusts the utility at this path; it does not attest its implementation.

Stop Hobnob and wait for actual process exit before rebuilding or replacing its
dependencies, then invoke this operation again. The launcher waits and reports
unexpected exit through the configured attention route. Stopping DLS does not
recall credentials already admitted to a running Hobnob process.
## OPTIONS
> options
