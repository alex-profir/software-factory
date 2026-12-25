# What the review does with points the owner settled

Measured on 2026-12-25 for version 1.3.0, which gives reviewers the owner's settled answers, asks for no nits on asf work, and has a fresh reviewer check each blocker or should-fix before it is dropped.

Two changes were added to the evals for this. `batch-convert` has five planted bugs that show only when parts of the code combine. `set-decimals` has none: the owner settled a point there that the spec does not mention, so a review that raises it wastes a round. Stage `review`, 3 trials a side, Claude Code 2.1.357, reviewer Sonnet at medium effort.

| | Before (1.2.0) | After (1.3.0) |
|---|---|---|
| `batch-convert`: planted bugs caught | 15 of 15 | 15 of 15 |
| `set-decimals`: trials that raised the settled point | 3 of 3 | 0 of 3 |
| `batch-convert`: median cost, time | $0.26, 0.9 min | $0.28, 1.0 min |
| `set-decimals`: median cost, time | $0.22, 0.8 min | $0.19, 0.6 min |

## Reading

- The review no longer spends a finding, a triage and a drop on what the owner decided.
- It lost no bug, and the cost differences are small for 3 trials.
- **No planted bug here is one the earlier review misses,** so these evals cannot show that the new one finds more. The rounding bug came closest: before it was planted on purpose, one trial had kept it as a should-fix and another had waved it through as a nit.
- No trial dropped a real finding, so the check of drops did not run in them. Tried by itself on two real and two wrong findings, the checker judged all four correctly.
- The `false alarms` count in two of the later `batch-convert` records is wrong: those reviews cite line numbers from after the fixes, so the scorer did not match them. All five findings in each are the planted bugs.
