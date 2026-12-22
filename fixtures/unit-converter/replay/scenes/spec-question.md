## Q1 · question · open
touches: CONV-002
blocks:
Should `convert` read a decimal comma, as in `convert 1,5 km m`? CONV-002 allows only a point, and a European user will type the comma.
1. Keep the point only (recommended) — and say so in the error
2. Read the comma — `1,5` is 1.5, and a text with both a comma and a point is refused
