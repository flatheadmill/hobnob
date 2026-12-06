function :help:hold { help=$(<${functions_source[:help:hold]:A:h}/help.md) }
function :args:hold { eval "$(args -bx h,help -s ,slug ,lineage ,reason -- "$@")" }
function :execute:hold {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_lineage:-} ]] || request+=( --lineage "$o_lineage" )
    [[ -z ${o_reason:-} ]] || request+=( --reason "$o_reason" )
    hobnob_client hold "${request[@]}"
}
