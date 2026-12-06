function :help:manifest { help=$(<${functions_source[:help:manifest]:A:h}/help.md) }
function :args:manifest { eval "$(args -bx h,help -s ,slug ,engine -- "$@")" }
function :execute:manifest {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    hobnob_client manifest "${request[@]}"
}
