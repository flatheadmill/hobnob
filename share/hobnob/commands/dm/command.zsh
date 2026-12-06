function :help:dm { help=$(<${functions_source[:help:dm]:A:h}/help.md) }
function :args:dm { eval "$(args -bx h,help -s ,slug ,engine ,operation ,user -- "$@")" }
function :execute:dm {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_user:-} ]] || request+=( --user "$o_user" )
    hobnob_client dm "${request[@]}"
}
