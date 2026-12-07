# desc
remove a channel or thread subscription
# opt help
Display help for `hobnob unfollow`.
# opt slug
Resident window; must agree with MUSTER_WINDOW_SLUG.
# opt engine
Configured engine alias; required when the destination is ambiguous.
# opt channel
Required channel ID on the selected immutable route.
# opt thread
Remove only this thread subscription; omit for channel scope. Empty values are refused.
# man
## DESCRIPTION
Without --thread, remove only the selected route's channel subscription. Existing
explicit and automatic thread follows remain, and already accepted attention items
are not discarded. Automatic thread follows expire after seven quiet days unless
an obligation remains open; explicit thread follows persist until removed.

With --thread, remove only that thread subscription. An overlapping channel follow
can still admit its new human messages: unfollow is not a per-thread mute. Mentions,
DMs and interactions retain their ordinary eligibility. This does not leave a Slack
channel or change another route's subscription. Output is JSON with scope channel
or thread.
## OPTIONS
> options
