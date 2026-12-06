function :help:upload { help=$(<${functions_source[:help:upload]:A:h}/help.md) }
function :args:upload { eval "$(args -bx h,help -s ,slug ,engine ,operation ,channel ,thread -- "$@")" }
function :execute:upload {
    (( $# > 0 && $# <= 4 )) || abend 'fatal: upload requires one to four files'
    typeset file
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    [[ -z ${o_thread:-} ]] || request+=( --thread "$o_thread" )
    for file in "$@"; do request+=( --files "${file:a}" ); done
    hobnob_client upload "${request[@]}"
}
