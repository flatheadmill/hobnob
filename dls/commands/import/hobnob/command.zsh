function :help:import:hobnob {
    help='# desc -- import Hobnob application and bot credentials confidentially'
}
function :args:import:hobnob { eval "$(args -bx h,help -rs ,slug ,engine -- "$@")" }
function :execute:import:hobnob {
    setopt localoptions pipefail
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset app_token bot_token record generation
    # Read from the foreground terminal without echo. Do not place tokens in
    # arguments, here-strings (temporary files), config files or child env vars.
    read -rs 'app_token?Slack app token: ' || return
    print -ru2 -- ''
    read -rs 'bot_token?Slack bot token: ' || return
    print -ru2 -- ''
    typeset root=${functions_source[:execute:import:hobnob]:A:h:h:h:h:h}
    builtin printf '%s\n%s\n' "$app_token" "$bot_token" |
        command env -u NODE_OPTIONS -u NODE_PATH node $root/dist/src/import.js "$o_slug" "$o_engine" |
        slurp record || { warn 'invalid confidential credential input'; return 65; }
    builtin print -rn -- "$record" | dls_token_put hobnob "$o_slug/$o_engine" || return
    generation=$(builtin print -rn -- "$record" | command jq -r '.generation') || return
    command env -u NODE_OPTIONS -u NODE_PATH node $root/dist/src/client.js credential-generation \
        --slug "$o_slug" --engine "$o_engine" --generation "$generation" || {
        warn 'credentials imported but the public restart marker could not be written; restart Hobnob explicitly'
        return 1
    }
    print -r -- 'Hobnob credentials imported; stop/start Hobnob to admit the new generation.'
}
