function :help:pending { help=$(<${functions_source[:help:pending]:A:h}/help.md) }
function :args:pending { eval "$(args -bx h,help -s ,slug ,engine ,limit ,cursor -- "$@")" }
function :execute:pending {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_limit:-} ]] || request+=( --limit "$o_limit" )
    [[ -z ${o_cursor:-} ]] || request+=( --cursor "$o_cursor" )
    hobnob_client pending "${request[@]}"
}
