/**
 * The participant vocabulary is deliberately closed. This map is also the
 * manifest's scope inventory, so a new social act must declare its method and
 * authority rather than slip through a generic api(METHOD) command.
 */
export const acts = {
  say: { method: "chat.postMessage", scopes: ["chat:write"], mutation: true },
  update: { method: "chat.update", scopes: ["chat:write"], mutation: true },
  delete: { method: "chat.delete", scopes: ["chat:write"], mutation: true },
  react: {
    method: "reactions.add",
    scopes: ["reactions:write"],
    mutation: true,
  },
  unreact: {
    method: "reactions.remove",
    scopes: ["reactions:write"],
    mutation: true,
  },
  pin: { method: "pins.add", scopes: ["pins:write"], mutation: true },
  unpin: { method: "pins.remove", scopes: ["pins:write"], mutation: true },
  bookmark: {
    method: "bookmarks.add",
    scopes: ["bookmarks:write"],
    mutation: true,
  },
  unbookmark: {
    method: "bookmarks.remove",
    scopes: ["bookmarks:write"],
    mutation: true,
  },
  join: {
    method: "conversations.join",
    scopes: ["channels:join"],
    mutation: true,
  },
  leave: {
    method: "conversations.leave",
    scopes: ["channels:read", "groups:read", "im:read", "mpim:read"],
    mutation: true,
  },
  "open-dm": {
    method: "conversations.open",
    scopes: ["im:write", "mpim:write"],
    mutation: true,
  },
  where: {
    method: "conversations.list",
    scopes: ["channels:read", "groups:read", "im:read", "mpim:read"],
    mutation: false,
  },
  who: { method: "users.list", scopes: ["users:read"], mutation: false },
  members: {
    method: "conversations.members",
    scopes: ["channels:read", "groups:read", "im:read", "mpim:read"],
    mutation: false,
  },
  read: {
    method: "conversations.history",
    scopes: [
      "channels:history",
      "groups:history",
      "im:history",
      "mpim:history",
    ],
    mutation: false,
  },
  replies: {
    method: "conversations.replies",
    scopes: [
      "channels:history",
      "groups:history",
      "im:history",
      "mpim:history",
    ],
    mutation: false,
  },
  "file-info": {
    method: "files.info",
    scopes: ["files:read"],
    mutation: false,
  },
  bookmarks: {
    method: "bookmarks.list",
    scopes: ["bookmarks:read"],
    mutation: false,
  },
  pins: { method: "pins.list", scopes: ["pins:read"], mutation: false },
  "upload-allocate": {
    method: "files.getUploadURLExternal",
    scopes: ["files:write"],
    mutation: true,
  },
  "upload-complete": {
    method: "files.completeUploadExternal",
    scopes: ["files:write"],
    mutation: true,
  },
  "bot-info": { method: "bots.info", scopes: ["users:read"], mutation: false },
} as const;
export type Act = keyof typeof acts;
export function manifest(resident: string): unknown {
  const displayName = resident[0]!.toUpperCase() + resident.slice(1);
  return {
    display_information: { name: displayName },
    features: {
      app_home: {
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      bot_user: { display_name: displayName, always_online: false },
    },
    oauth_config: {
      scopes: {
        bot: [
          ...new Set([
            "app_mentions:read",
            ...Object.values(acts).flatMap((act) => act.scopes),
          ]),
        ].sort(),
      },
    },
    settings: {
      socket_mode_enabled: true,
      interactivity: { is_enabled: true },
      event_subscriptions: {
        bot_events: [
          "app_mention",
          "message.channels",
          "message.groups",
          "message.im",
          "message.mpim",
          "member_joined_channel",
          "member_left_channel",
        ],
      },
      org_deploy_enabled: false,
      token_rotation_enabled: false,
    },
  };
}
