# list-units List the units
status: approved
size: normal
risk: medium
surfaces:
branch: feat/list-units
ticket: none
specs: CONV-010, CONV-011
approved: Factory Eval, 2026-11-25

## Done means
- CONV-010 works as specified
- CONV-011 works as specified

## Tasks
- [ ] 1. List the known units with `convert --list` (CONV-010)
- [ ] 2. Name `--list` in the usage error (CONV-011)
- [ ] 3. Tests for the list and the usage error (CONV-010, CONV-011)

## Decisions
- `--list` reads the units from the table `convert` uses, so the two cannot drift apart.
- `--list` prints the units in the order of that table: the metric ones, then the imperial ones, each from the smallest (`mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`, `mi`).
