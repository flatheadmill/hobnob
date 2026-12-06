function :help:file-info { help=$(<${functions_source[:help:file-info]:A:h}/help.md) }
function :args:file-info { eval "$(args -bx h,help -s ,slug ,engine ,file -- "$@")" }
function :execute:file-info {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_file:-} ]] || request+=( --file "$o_file" )
    hobnob_client file-info "${request[@]}"
}
