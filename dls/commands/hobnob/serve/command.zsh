function :help:hobnob:serve { help=$(<${functions_source[:help:hobnob:serve]:A:h}/help.md) }
function :args:hobnob:serve { eval "$(args -bx h,help -- "$@")" }
function :execute:hobnob:serve { (( $# == 0 )) || return 64; dls_execute "$@" }
function :dls:hobnob:serve {
    emulate -L zsh -o pipefail -o no_bgnice
    (( $# == 0 )) || return 64
    (( ${#secret} > 0 && ${#secret} <= 128 && ${+hobnob} )) || return 78
    [[ $HOME = /* && -n ${hobnob[attention]:-} ]] || return 78
    typeset root=${functions_source[:dls:hobnob:serve]:A:h:h:h:h:h}
    [[ $root = /* ]] || return 70
    # XDG bases must be absolute; empty/unset/relative values use the default.
    typeset state=${${XDG_STATE_HOME:#[^/]*}:-$HOME/.local/state}/hobnob
    state=${state:a}
    typeset key
    typeset -a environment=()
    for key in HOME PATH TMPDIR XDG_CONFIG_HOME XDG_STATE_HOME; do
        [[ -z ${(P)key} ]] || environment+=( "$key=${(P)key}" )
    done
    # These settings and the secret map belong to the running DLS generation.
    # Do not source configuration here or choose an executable from caller cwd.
    {
        print -r -- "HOBNOB-CREDENTIALS 1 ${#secret}"
        for key in ${(ok)secret}; do
            printf '%s\t%s\n' "$key" "$secret[$key]"
        done
    } | (
        # Duplicate only after the pipeline has installed stdin. Combining the
        # descriptor swap with the pipeline command's redirects can duplicate
        # /dev/null under Zsh's multio setup instead of the admission pipe.
        exec 3<&0 < /dev/null
        exec /usr/bin/env -i "${environment[@]}" /bin/zsh -f "$root/libexec/serve" \
            "$state" "$hobnob[attention]" "${hobnob[ledger]-ws://127.0.0.1:6502}"
    )
}
