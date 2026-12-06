# desc
post stdin as a new message
# opt help
Display help for `hobnob say`.
# opt slug
Resident window; must agree with MUSTER_WINDOW_SLUG.
# opt engine
Configured engine alias; required when the destination is ambiguous.
# opt operation
Stable caller-known operation key. Reuse only for exactly the same intention.
# opt channel
Set channel.
# opt thread
Set thread.
# man
## DESCRIPTION
Post stdin as a new message. Output is exact JSON records.
Read the UTF-8 message body from standard input, preserving trailing newlines.
A generated key is printed and persisted before submission. Exit 4 means unknown; inspect the receipt before repeating a social act.
## OPTIONS
> options
