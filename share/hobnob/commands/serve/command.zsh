function :help:serve { help=$(<${functions_source[:help:serve]:A:h}/help.md) }
function :args:serve { eval "$(args -bx h,help -- "$@")" }
function :execute:serve {
    (( $# == 0 )) || abend 'fatal: serve takes no arguments; launch settings belong in the XDG Hobnob config.zsh'
    command dls hobnob serve
}
