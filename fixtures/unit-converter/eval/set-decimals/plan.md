# set-decimals Set the number of decimals
status: approved
size: normal
risk: medium
surfaces:
branch: feat/set-decimals
ticket: none
specs: CONV-050
approved: Factory Eval, 2026-12-25

## Done means
- CONV-050 works as specified

## Tasks
- [ ] 1. Read the number of decimals and round to it (CONV-050)
- [ ] 2. Take `--decimals <n>` before the value (CONV-050)
- [ ] 3. Tests for the decimals (CONV-050)

## Decisions
- The option goes before the value, and only there (Q2). The usage error stays as it is.
