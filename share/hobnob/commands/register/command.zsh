function :help:register { help=$(<${functions_source[:help:register]:A:h}/help.md) }
function :args:register { eval "$(args -bx h,help ,enterprise-install -s ,slug ,engine ,team ,app ,bot-user ,bot ,enterprise ,installation-team ,lineage ,instructions -- "$@")" }
function :execute:register {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_team:-} ]] || request+=( --team "$o_team" )
    [[ -z ${o_app:-} ]] || request+=( --app "$o_app" )
    [[ -z ${o_bot_user:-} ]] || request+=( --bot-user "$o_bot_user" )
    [[ -z ${o_bot:-} ]] || request+=( --bot "$o_bot" )
    [[ -z ${o_enterprise:-} ]] || request+=( --enterprise "$o_enterprise" )
    [[ -z ${o_installation_team:-} ]] || request+=( --installation-team "$o_installation_team" )
    [[ -z ${o_lineage:-} ]] || request+=( --lineage "$o_lineage" )
    [[ -z ${o_instructions:-} ]] || request+=( --instructions "$o_instructions" )
    (( ${o_enterprise_install:-0} )) && request+=( --enterprise-install )
    hobnob_client register "${request[@]}"
}
