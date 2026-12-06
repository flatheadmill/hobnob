function :help:status { help=$(<${functions_source[:help:status]:A:h}/help.md) }
function :args:status { eval "$(args -bx h,help -s ,slug ,engine -- "$@")" }
function :execute:status {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    hobnob_client status "${request[@]}"
}
