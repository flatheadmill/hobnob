function :help:pass { help=$(<${functions_source[:help:pass]:A:h}/help.md) }
function :args:pass { eval "$(args -bx h,help -s ,slug ,item -- "$@")" }
function :execute:pass {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_item:-} ]] || request+=( --item "$o_item" )
    hobnob_client pass "${request[@]}"
}
