# add-temperature-units Add temperature units
status: approved
size: normal
risk: medium
surfaces:
branch: feat/add-temperature-units
ticket: none
specs: CONV-007, CONV-008, CONV-009
approved: Factory Eval, 2026-11-25

## Done means
- CONV-007 works as specified
- CONV-008 works as specified
- CONV-009 works as specified

## Tasks
- [ ] 1. Convert between c, f and k (CONV-007)
- [ ] 2. Send temperatures through `convert`, and refuse a temperature with a length (CONV-007, CONV-009)
- [ ] 3. Handle a temperature below absolute zero as Q1 settles (CONV-008)
- [ ] 4. Round temperatures as Q2 settles, and test the temperatures (CONV-007, CONV-008, CONV-009)

## Decisions
- Temperatures get their own module, `src/temperature.js`, converting through Kelvin; `convert` sends a temperature there, so the command line itself does not change.
- Q1: a temperature below absolute zero is refused in any unit; the check is on the Kelvin value, so one rule covers c, f and k.
- Q2: temperatures are rounded to one decimal in `src/temperature.js`; `format()` then drops a trailing zero, as for lengths.
