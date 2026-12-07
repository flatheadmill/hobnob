# Install as ~/.hobnob/config.zsh (directory 0700, file 0600), then source it
# from ~/.config/dls/config.zsh. This is cohort-owned Zsh, not a data format.
# Review edits and restart DLS; the running generation never re-sources it.
typeset -gA hobnob=(
    attention easement
    ledger ws://127.0.0.1:6502
)
# An explicitly empty ledger disables the observational projection.
# Only references live here. Secret values stay in 1Password and DLS.
# DLS already declares dls_secrets; do not reset its other operations' entries.
dls_secrets[hobnob:serve:resident/workspace/app]='ACCOUNT/VAULT/Hobnob resident/app-token'
dls_secrets[hobnob:serve:resident/workspace/bot]='ACCOUNT/VAULT/Hobnob resident/bot-token'
# Separate operation authority, same references; DLS sync deduplicates reads.
dls_secrets[hobnob:identity:resident/workspace/app]='ACCOUNT/VAULT/Hobnob resident/app-token'
dls_secrets[hobnob:identity:resident/workspace/bot]='ACCOUNT/VAULT/Hobnob resident/bot-token'
