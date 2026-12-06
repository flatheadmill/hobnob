function :help:unfollow { help=$(<${functions_source[:help:unfollow]:A:h}/help.md) }
function :args:unfollow { eval "$(args -bx h,help -s ,slug ,engine ,channel ,thread -- "$@")" }
function :execute:unfollow {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_thread:-} ]] || request+=( --thread "$o_thread" )
    hobnob_client unfollow "${request[@]}"
}
