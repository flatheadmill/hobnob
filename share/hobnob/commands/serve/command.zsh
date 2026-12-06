function :help:serve { help=$(<${functions_source[:help:serve]:A:h}/help.md) }
function :args:serve { eval "$(args -bx h,help -- "$@")" }
function :execute:serve {
    (( $# == 0 )) || abend 'fatal: serve takes no arguments; review the DLS launch operation first'
    command dls hobnob-serve
}
