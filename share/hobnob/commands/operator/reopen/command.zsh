function :help:operator:reopen { help=$(<${functions_source[:help:operator:reopen]:A:h}/help.md) }
function :args:operator:reopen { eval "$(args -bx h,help -s ,lineage ,reason -a ,selected -- "$@")" }
function :execute:operator:reopen {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    [[ -n ${o_lineage:-} && -n ${o_reason:-} ]] || abend 'fatal: --lineage and --reason are required'
    typeset item
    typeset -a request=( --lineage "$o_lineage" --reason "$o_reason" )
    for item in "${o_selected[@]}"; do request+=( --selected "$item" ); done
    hobnob_client operator-reopen "${request[@]}"
}
