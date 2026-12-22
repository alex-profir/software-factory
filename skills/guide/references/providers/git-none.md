# Git host: none

No git host. Never push; there is no PR. Work ends with its finishing commit on its branch, and the owner merges it locally.

| Verb | How |
|---|---|
| push | Nothing. |
| open PR | Nothing. The report says `pr: none`. |
| PR state | Merged when `git branch --merged <git.base> --format='%(refname:short)'` lists the branch; otherwise open. |
| merged PRs | `git branch --merged <git.base>` (`asf tidy` asks this itself). |
| PR head | Nothing: there are no PRs; review a branch instead. |
