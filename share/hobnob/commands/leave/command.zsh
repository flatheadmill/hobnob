function :help:leave { help=$(<${functions_source[:help:leave]:A:h}/help.md) }
function :args:leave { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel -- "$@")" }
function :execute:leave {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    hobnob_client leave "${request[@]}"
}
