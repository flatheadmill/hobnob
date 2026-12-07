/** Read-only setup, before registration. No Store, runtime, socket or ledger.
 * The stable DLS operation sends exactly the selected pair. Only its bot token
 * is used; the app token's pairing still requires the daemon's Socket Mode hello.
 */
import { WebAPIPlatformError } from "@slack/web-api";
import { credential, type Credential } from "./credentials.js";
import {
  name,
  object,
  Refusal,
  requireThat,
  slackId,
  string,
} from "./model.js";
import { authenticationFailure, webClient, type SlackClient } from "./slack.js";

// Only known codes may cross the diagnostic boundary, never arbitrary server
// text (even if it happens to look like an error code).
const rejections = new Set([
  "missing_scope",
  "bot_not_found",
  "bots_not_found",
  "team_not_found",
  "team_access_not_granted",
  "invalid_arguments",
  "invalid_arg_name",
  "no_permission",
  "access_denied",
  "not_allowed_token_type",
]);

function id(value: unknown, prefix: RegExp): string {
  const result = slackId(string(value));
  requireThat(prefix.test(result), "invalid_identity");
  return result;
}

export async function identity(
  admitted: Credential[],
  resident: string,
  engine: string,
  makeClient: (token: string) => SlackClient = webClient,
) {
  name(resident);
  name(engine);
  requireThat(
    admitted.length === 1 &&
      admitted[0]?.resident === resident &&
      admitted[0]?.engine === engine,
    "identity_pair_required",
  );
  const selected = credential(admitted[0]);
  const client = makeClient(selected.botToken);
  // Only fixed identity methods. Never serialize an SDK exception: it may
  // contain tokens or request headers. Even a lookup failure emits no record.
  const call = async (method: "auth.test" | "bots.info", args = {}) => {
    try {
      return object(await client.apiCall(method, args));
    } catch (error) {
      throw new Refusal(
        authenticationFailure(error) ??
          (error instanceof WebAPIPlatformError &&
          rejections.has(error.data.error)
            ? `slack:${error.data.error}`
            : "identity_lookup_unknown"),
      );
    }
  };
  const auth = await call("auth.test");
  requireThat(auth.ok === true, "identity_lookup_rejected");
  requireThat(
    auth.is_enterprise_install === undefined ||
      auth.is_enterprise_install === false,
    "workspace_token_required",
  );
  const team = id(auth.team_id, /^T/),
    botUser = id(auth.user_id, /^[UW]/),
    botId = id(auth.bot_id, /^B/),
    enterprise =
      auth.enterprise_id == null || auth.enterprise_id === ""
        ? null
        : id(auth.enterprise_id, /^E/);
  const response = await call("bots.info", { bot: botId, team_id: team });
  requireThat(response.ok === true, "identity_lookup_rejected");
  const bot = object(response.bot);
  requireThat(
    bot.id === botId &&
      bot.user_id === botUser &&
      (bot.deleted === undefined || bot.deleted === false),
    "bot_identity_mismatch",
  );
  return {
    slug: resident,
    engine,
    team,
    app: id(bot.app_id, /^A/),
    "bot-user": botUser,
    bot: botId,
    enterprise,
    "installation-team": team,
    "enterprise-install": false,
    verification: {
      botToken: "auth.test+bots.info",
      appToken: "shape-checked-not-verified",
    },
  };
}
