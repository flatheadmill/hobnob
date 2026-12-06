function :help:bookmark { help=$(<${functions_source[:help:bookmark]:A:h}/help.md) }
function :args:bookmark { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,title ,link -- "$@")" }
function :execute:bookmark {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_title:-} ]] || request+=( --title "$o_title" )
    [[ -z ${o_link:-} ]] || request+=( --link "$o_link" )
    hobnob_client bookmark "${request[@]}"
}
