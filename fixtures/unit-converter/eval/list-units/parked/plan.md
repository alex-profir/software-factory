# list-units List the units
status: parked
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
- [ ] 1. BLOCKED → Q1: List the known units with `convert --list` (CONV-010)
- [ ] 2. BLOCKED → Q1: Name `--list` in the usage error (CONV-011)
- [ ] 3. BLOCKED → Q1: Tests for the list and the usage error (CONV-010, CONV-011)

## Decisions
- `--list` reads the units from the table `convert` uses, so the two cannot drift apart.
