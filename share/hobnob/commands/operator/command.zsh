function :help:operator { help='# desc -- explicit local operator acts' }
function :args:operator { eval "$(args -UC -bx h,help -- "$@")" }
function :execute:operator { delegate "$@" }
