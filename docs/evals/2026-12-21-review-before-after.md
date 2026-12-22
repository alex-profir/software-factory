# Review before and after the audit, 2026-12-21

The 2026-12-14 audit made review lighter. It went from two fresh-eyes rounds at `high` effort to a fresh-eyes round 1 and a follow-up round 2, both at `medium`. No eval had measured that change. This one runs the review stage on both commits on the same day.

## Setup

| | Before | After |
|---|---|---|
| Version | the last one before the audit | the one after it |
| Records | `.evals/2026-12-21-pre-audit-review` | `.evals/2026-12-21-post-audit-review` |
| Reviewers | round 1 fresh-eyes, round 2 fresh-eyes, Sonnet, `high` | round 1 fresh-eyes, round 2 follow-up, Sonnet, `medium` |

The setup was the same on both sides: stage `review`, key `list-units`, 3 trials. Both used Claude Code 2.1.347, the default model (the main session ran on Opus 5.5) and plugin fingerprint `40b9e844…`. The records are gitignored, so they stay on the machine that ran them.

## Results

| Median per trial | Before | After | Change |
|---|---|---|---|
| Planted problems caught | 12/12 (pooled) | 12/12 (pooled) | same, 0 false alarms |
| Reviewer cost (Sonnet) | $0.119 (0.114–0.134) | $0.051 (0.050–0.059) | −57% |
| Main session cost (Opus) | $0.51 (0.41–0.57) | $0.46 (0.44–0.62) | noise |
| Whole trial cost | $0.63 | $0.51 | −19% |
| Time | 1.59 min | 1.25 min | −21% |

`pnpm eval compare` gives the review/list-units pair `revert`, with "no gain beyond the baseline's spread". The time gain was 20.4 s against a 24.4 s spread, and the cost gain $0.12 against a $0.15 spread. The overall verdict is `reject` for a reason that doesn't apply here. The after-run's `changed` list, taken against local `main`, includes `.claude/skills/bench-improve/SKILL.md`. Both sides were judged by the same checkout's `scripts/eval`.

## Reading

- Reviewers cost less than half as much, and the two sides' ranges don't overlap. They caught just as much on this fixture.
- The main session that orchestrates the review is about 85% of a trial's cost. Its trial-to-trial spread is larger than the whole reviewer saving, so the total gain is not proven at 3 trials a side.
- `list-units` is a small diff below high risk. It exercises only the effort drop and the follow-up round 2. The high-risk routing (adversarial only) and the rule that skips the UI reviewer on small diffs are not measured here.
