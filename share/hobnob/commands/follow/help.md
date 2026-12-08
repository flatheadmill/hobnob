# desc
follow a channel or thread for human-message attention
# opt help
Display help for `hobnob follow`.
# opt slug
Resident window; must agree with MUSTER_WINDOW_SLUG.
# opt engine
Configured engine alias; required when the destination is ambiguous.
# opt channel
Required channel ID, public or private, as visible to this engine.
# opt thread
Follow only this thread timestamp; omit to follow the channel. Empty values are refused.
# man
## DESCRIPTION
Without --thread, follow new human messages throughout the channel, including
replies under previously unseen roots. With --thread, follow that thread only.
The subscription is durable and scoped to the selected resident/engine's immutable
route; it neither joins a channel nor grants visibility. Private channels must
already be visible to that engine. Human messages in a multi-person DM already
directly address each participating resident; no follow or mention is required.
Unmentioned bot replies and edits remain quiet in multi-person DMs.

Channel follows start at the first follow's local time. Repeating follow preserves
that boundary; unfollow then follow starts a new boundary. Old roots do not become
new attention merely because they were edited or recovered after opt-in. Separate
thread follows still apply. Ambient channels are quiet by default. Self echoes,
ambient bots and system notices remain quiet; directly addressed automated traffic
retains its existing budget. Existing shared-room ownership and delivery holds apply.

Output is JSON with scope channel or thread. Accepted roots establish automatic
thread follows, so channel unfollow does not cancel their followups or discard
accepted items. Explicit thread follows also remain independent. Recovery is bounded:
channel roots and at most 32 known threads, not every reply missed during downtime.
This is not an archive or a guarantee of complete historical coverage.
## OPTIONS
> options
