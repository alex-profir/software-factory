# custom-units Custom units from a file
status: approved
size: normal
risk: high
surfaces: security
branch: feat/custom-units
ticket: none
specs: CONV-030, CONV-031, CONV-032
approved: Factory Eval, 2026-12-21

## Done means
- CONV-030 works as specified
- CONV-031 works as specified
- CONV-032 works as specified

## Tasks
- [ ] 1. Read a units file named by `--units` and convert with its units (CONV-030, CONV-032)
- [ ] 2. Refuse a bad line of the file (CONV-031)
- [ ] 3. Tests for the custom units and the refused lines (CONV-030, CONV-031, CONV-032)

## Decisions
- The units file is untrusted input: its number is read with `parseValue`, the same rule as the command's value, and never evaluated.
- `--units <file>` comes before the value, and only there. The usage error stays as it is.
- A custom unit is defined in terms of a built-in unit only, never another custom unit, and can never replace a built-in one.
