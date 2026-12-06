function :help:receipt { help=$(<${functions_source[:help:receipt]:A:h}/help.md) }
function :args:receipt { eval "$(args -bx h,help -s ,slug ,engine ,operation -- "$@")" }
function :execute:receipt {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    hobnob_client receipt "${request[@]}"
}
