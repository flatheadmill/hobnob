function :help:say { help=$(<${functions_source[:help:say]:A:h}/help.md) }
function :args:say { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,thread -- "$@")" }
function :execute:say {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_thread:-} ]] || request+=( --thread "$o_thread" )
    hobnob_client say "${request[@]}"
}
