function :help:delete { help=$(<${functions_source[:help:delete]:A:h}/help.md) }
function :args:delete { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,message -- "$@")" }
function :execute:delete {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_message:-} ]] || request+=( --message "$o_message" )
    hobnob_client delete "${request[@]}"
}
