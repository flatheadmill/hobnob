function :help:hobnob:identity { help=$(<${functions_source[:help:hobnob:identity]:A:h}/help.md) }
function :args:hobnob:identity {
    typeset parsed
    parsed=$(args -bx h,help -- "$@") || return $?
    eval "$parsed"
}
function :execute:hobnob:identity { (( $# == 2 )) || return 64; dls_execute "$@" }
function :dls:hobnob:identity {
    emulate -L zsh -o pipefail -o no_bgnice
    (( $# == 2 )) || return 64
    [[ $1 =~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$' &&
       $2 =~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$' ]] || return 64
    typeset app_key=$1/$2/app bot_key=$1/$2/bot
    (( ${+secret[$app_key]} && ${+secret[$bot_key]} )) || return 78
    typeset root=${functions_source[:dls:hobnob:identity]:A:h:h:h:h:h}
    [[ $root = /* && $HOME = /* ]] || return 70
    typeset key
    typeset -a environment=()
    for key in HOME PATH TMPDIR XDG_CONFIG_HOME XDG_STATE_HOME; do
        [[ -z ${(P)key} ]] || environment+=( "$key=${(P)key}" )
    done
    # Identity is separately declared in DLS. Only the selected complete pair
    # crosses this pipe; no sibling resident's credentials reach the utility.
    {
        print -r -- 'HOBNOB-CREDENTIALS 1 2'
        printf '%s\t%s\n' "$app_key" "$secret[$app_key]" "$bot_key" "$secret[$bot_key]"
    } | (
        # Install the pipe before duplicating stdin (Zsh multio ordering).
        exec 3<&0 < /dev/null
        exec /usr/bin/env -i "${environment[@]}" /bin/zsh -f "$root/libexec/identity" "$@"
    )
}
