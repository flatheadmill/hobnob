function :help:bookmarks { help=$(<${functions_source[:help:bookmarks]:A:h}/help.md) }
function :args:bookmarks { eval "$(args -bx h,help -s ,slug ,engine ,channel -- "$@")" }
function :execute:bookmarks {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_channel:-} ]] || request+=( --channel "$o_channel" )
    hobnob_client bookmarks "${request[@]}"
}
