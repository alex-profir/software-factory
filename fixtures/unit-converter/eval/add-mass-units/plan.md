# add-mass-units Add mass units
status: approved
size: normal
risk: low
surfaces:
branch: feat/add-mass-units
ticket: none
specs: CONV-020, CONV-021, CONV-022
approved: Factory Eval, 2026-12-21

## Done means
- CONV-020 works as specified
- CONV-021 works as specified
- CONV-022 works as specified

## Tasks
- [ ] 1. Convert the metric masses mg, g, kg and t (CONV-020)
- [ ] 2. Convert the imperial masses oz, lb and st (CONV-021)
- [ ] 3. Refuse to convert between a length and a mass (CONV-022)
- [ ] 4. Unit tests for the masses and the refusal, in test/units.test.js (CONV-020, CONV-021, CONV-022)
- [ ] 5. CLI tests for the masses and the refusal, in test/cli.test.js (CONV-020, CONV-021, CONV-022)

## Decisions
- Units are kept in one table per kind, lengths in metres and masses in grams, and `convert` refuses two units of different kinds.
- The imperial masses use their exact definitions, never rounded factors: 1 lb = 453.59237 g, 1 oz = 1/16 lb, 1 st = 14 lb.
