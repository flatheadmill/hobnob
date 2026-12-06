function :help:unbookmark { help=$(<${functions_source[:help:unbookmark]:A:h}/help.md) }
function :args:unbookmark { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,bookmark -- "$@")" }
function :execute:unbookmark {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_bookmark:-} ]] || request+=( --bookmark "$o_bookmark" )
    hobnob_client unbookmark "${request[@]}"
}
