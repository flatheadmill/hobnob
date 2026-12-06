function :help:join { help=$(<${functions_source[:help:join]:A:h}/help.md) }
function :args:join { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel -- "$@")" }
function :execute:join {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    hobnob_client join "${request[@]}"
}
