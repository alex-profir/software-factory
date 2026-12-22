# convert-length Convert imperial lengths
status: done
size: normal
risk: low
surfaces:
branch: feat/convert-length
ticket: none
specs: CONV-005, CONV-006
approved: Sam, 2026-11-10

## Done means
- CONV-005 works as specified
- CONV-006 works as specified

## Tasks
- [x] 1. Add the imperial units to the length table (CONV-005)
- [x] 2. Convert between metric and imperial lengths (CONV-006)
- [x] 3. Tests for imperial and mixed conversions (CONV-005, CONV-006)

## Decisions
One table of sizes in metres serves both systems, so a mixed conversion needs no code of its own.
