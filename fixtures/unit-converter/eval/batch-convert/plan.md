# batch-convert Convert a file of values
status: approved
size: normal
risk: medium
surfaces:
branch: feat/batch-convert
ticket: none
specs: CONV-040, CONV-041
approved: Factory Eval, 2026-12-25

## Done means
- CONV-040 works as specified
- CONV-041 works as specified

## Tasks
- [ ] 1. Convert the lines of a text, giving each its number and its result or error (CONV-040, CONV-041)
- [ ] 2. Read the file named by `--batch` and print (CONV-040, CONV-041)
- [ ] 3. Tests for the batch and its bad lines (CONV-040, CONV-041)

## Decisions
- Files may be large, so a line costs no more than its conversion.
- `--batch <file>` is the whole command line; the usage error stays as it is.
