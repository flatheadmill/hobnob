function :help:who { help=$(<${functions_source[:help:who]:A:h}/help.md) }
function :args:who { eval "$(args -bx h,help -s ,slug ,engine ,channel ,cursor ,limit -- "$@")" }
function :execute:who {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_cursor:-} ]] || request+=( --cursor "$o_cursor" )
    [[ -z ${o_limit:-} ]] || request+=( --limit "$o_limit" )
    hobnob_client who "${request[@]}"
}
