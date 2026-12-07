# Non-secret declarations to merge into the reviewed DLS config. Replace every
# account/vault/item/field with the intended 1Password reference. Tokens stay in
# 1Password. Map keys are <resident>/<engine>/app and <resident>/<engine>/bot.
# DLS sync and restart load this predeclared inventory before Hobnob can use it.
# Prerequisite: the broker already uses its ordinary encrypted snapshot source.
# Source mode and recipient are broker-wide settings reviewed through DLS setup;
# this fragment adds only Hobnob references and preserves those existing choices.
dls_secrets[hobnob-serve:resident/workspace/app]='ACCOUNT/VAULT/Hobnob resident/app-token'
dls_secrets[hobnob-serve:resident/workspace/bot]='ACCOUNT/VAULT/Hobnob resident/bot-token'
