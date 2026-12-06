function :help:unreact { help=$(<${functions_source[:help:unreact]:A:h}/help.md) }
function :args:unreact { eval "$(args -bx h,help -s ,slug ,engine ,operation ,item ,channel ,message ,emoji -- "$@")" }
function :execute:unreact {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_item:-} ]] || request+=( --item "$o_item" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_message:-} ]] || request+=( --message "$o_message" )
    [[ -z ${o_emoji:-} ]] || request+=( --emoji "$o_emoji" )
    hobnob_client unreact "${request[@]}"
}
