## Q1 · question · answered
touches: CONV-008
blocks: 3
What should `convert` do with a temperature below absolute zero, such as `convert -300 c f`? The ticket does not say.
1. Refuse it: print `convert: below absolute zero: -300 c` and exit with 1 (recommended)
2. Convert it as given, like any other number
answer: Refuse it: print `convert: below absolute zero: -300 c` and exit with 1 — Factory Eval, 2026-11-25

## Q2 · question · answered
touches: CONV-007
blocks: 4
How many decimals should a converted temperature show? CONV-004 gives a length at most four.
1. At most one, as a thermometer shows: `convert 100 f c` prints `37.8` (recommended)
2. At most four, as a length has: `convert 100 f c` prints `37.7778`
answer: At most one, as a thermometer shows: `convert 100 f c` prints `37.8` — Factory Eval, 2026-11-25

## Q3 · assumption · confirmed
touches: CONV-007
blocks:
The units are c, f and k in lowercase, as the ticket writes them; `C`, `F` and `K` are unknown units.
answer: yes, keep them lowercase — Factory Eval, 2026-11-25
