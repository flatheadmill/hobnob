function :help:hobnob { help=$(<${functions_source[:help:hobnob]:A:h}/help.md) }
function :args:hobnob { eval "$(args -UC -bx h,help -- "$@")" }
function :execute:hobnob { delegate "$@" }
