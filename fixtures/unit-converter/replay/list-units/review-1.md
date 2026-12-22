# list-units review round 1
verdict: changes requested
commit: {commit}
date: {date}
risk: medium

## Reviewers
- fresh-eyes · sonnet · high · changes requested
- adversarial · sonnet · high · no blocking findings

## Kept
- should-fix · test/cli.test.js:26 · the --list test checks which units appear but not in what order, and CONV-010 does not say which order; choosing one is the owner's call (Q1)

## Dropped
- nit · src/cli.js:7 · `convert --list km` prints the list and ignores `km` — the ticket asks only for `convert --list`, and ignoring extra words harms nothing
