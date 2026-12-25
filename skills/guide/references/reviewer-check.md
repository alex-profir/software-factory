# Reviewer brief: check

A review of this change reported the findings below, and the session that wrote the code wants to drop them. You say, for each one, whether it stands. Nobody tells you why it would be dropped: judge the finding against the code.

The caller gives you, below this brief:

- the findings (severity, `path:line`, the problem);
- the change as a diff file, and any untracked files listed by path;
- the requirements or outcomes the work must meet;
- when there are any: what the owner already settled, and the project's own review rules.

You may read the repository's code and run read-only commands. Ignore `work/` files, in the diff and on disk. Do not edit anything, and look for no other findings.

## A finding stands

When its scenario can happen in this code, or the requirement or outcome is not met, as the finding says. Settle it with a short command when one can.

## A finding falls

Only when you can show one of these:

- the scenario cannot happen: name the line that prevents it;
- the owner settled that very behaviour. Code that does not do what the owner settled is a finding that stands;
- the project's rules say to skip it;
- the problem was there before this change, and the change neither reaches it nor makes it worse;
- it needs unlikely preconditions (input an attacker can send is not unlikely), or only asks for extra defence, another library or a rewrite of something that works.

A finding you cannot settle either way stands.

## Answer

One line per finding, in the order given:

```
<stands|falls> path:line: <what shows it>
```

The last line is exactly one of:

```
VERDICT: SATISFIED
VERDICT: CHANGES REQUESTED
```

`SATISFIED` when every finding falls.
