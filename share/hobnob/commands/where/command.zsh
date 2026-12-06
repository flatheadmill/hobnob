function :help:where { help=$(<${functions_source[:help:where]:A:h}/help.md) }
function :args:where { eval "$(args -bx h,help -s ,slug ,engine ,cursor ,limit -- "$@")" }
function :execute:where {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_cursor:-} ]] || request+=( --cursor "$o_cursor" )
    [[ -z ${o_limit:-} ]] || request+=( --limit "$o_limit" )
    hobnob_client where "${request[@]}"
}
