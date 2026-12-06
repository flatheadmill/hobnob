function :help:read { help=$(<${functions_source[:help:read]:A:h}/help.md) }
function :args:read { eval "$(args -bx h,help -s ,slug ,engine ,item ,channel ,thread ,cursor ,limit -- "$@")" }
function :execute:read {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_item:-} ]] || request+=( --item "$o_item" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_thread:-} ]] || request+=( --thread "$o_thread" )
    [[ -z ${o_cursor:-} ]] || request+=( --cursor "$o_cursor" )
    [[ -z ${o_limit:-} ]] || request+=( --limit "$o_limit" )
    hobnob_client read "${request[@]}"
}
