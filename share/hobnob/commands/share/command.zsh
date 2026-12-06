function :help:share { help=$(<${functions_source[:help:share]:A:h}/help.md) }
function :args:share { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,thread ,file -- "$@")" }
function :execute:share {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_thread:-} ]] || request+=( --thread "$o_thread" )
    [[ -z ${o_file:-} ]] || request+=( --file "$o_file" )
    hobnob_client share "${request[@]}"
}
