function :help:fetch { help=$(<${functions_source[:help:fetch]:A:h}/help.md) }
function :args:fetch { eval "$(args -bx h,help -s ,slug ,engine ,operation ,file ,output -- "$@")" }
function :execute:fetch {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_file:-} ]] || request+=( --file "$o_file" )
    [[ -z ${o_output:-} ]] || request+=( --output "${o_output:a}" )
    hobnob_client fetch "${request[@]}"
}
