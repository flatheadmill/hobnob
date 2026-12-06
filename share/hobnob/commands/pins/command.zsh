function :help:pins { help=$(<${functions_source[:help:pins]:A:h}/help.md) }
function :args:pins { eval "$(args -bx h,help -s ,slug ,engine ,channel -- "$@")" }
function :execute:pins {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    hobnob_client pins "${request[@]}"
}
