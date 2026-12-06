function :help:reply { help=$(<${functions_source[:help:reply]:A:h}/help.md) }
function :args:reply { eval "$(args -bx h,help ,interim -s ,slug ,engine ,operation ,item -- "$@")" }
function :execute:reply {
    (( $# == 0 )) || abend 'fatal: unexpected positional arguments'
    typeset -a request=()
    [[ -z ${o_slug:-} ]] || request+=( --slug "$o_slug" )
    [[ -z ${o_engine:-} ]] || request+=( --engine "$o_engine" )
    [[ -z ${o_operation:-} ]] || request+=( --operation "$o_operation" )
    [[ -z ${o_item:-} ]] || request+=( --item "$o_item" )
    (( ${o_interim:-0} )) && request+=( --interim )
    hobnob_client reply "${request[@]}"
}
