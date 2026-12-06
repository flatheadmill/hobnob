# desc
stop this daemon deliberately
# opt help
Display help for `hobnob stop`.
# man
## DESCRIPTION
Stop this daemon deliberately through the separate local operator socket. Stop accepting requests, drain for up to 30 seconds, then exit without automatic restart. Any unfinished submission remains recoverable as unknown. `dls stop` stops credential admission, not this already-admitted process. Output is exact JSON records.
## OPTIONS
> options
