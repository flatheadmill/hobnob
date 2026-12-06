# desc
reply from stdin to an attention item
# opt help
Display help for `hobnob reply`.
# opt slug
Resident window; must agree with MUSTER_WINDOW_SLUG.
# opt engine
Configured engine alias; required when the destination is ambiguous.
# opt operation
Stable caller-known operation key. Reuse only for exactly the same intention.
# opt item
Durable attention item; its route and response address remain fixed.
# opt interim
Keep the obligation open after this reply.
# man
## DESCRIPTION
Reply from stdin to an attention item. Output is exact JSON records.
Read the UTF-8 message body from standard input, preserving trailing newlines.
A generated key is printed and persisted before submission. Exit 4 means unknown; inspect the receipt before repeating a social act.
## OPTIONS
> options
