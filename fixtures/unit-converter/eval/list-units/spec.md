
## Listing units

### CONV-010 List the units · planned → list-units
`convert --list` prints every unit the command knows, one per line, and exits with 0.
- WHEN the command is `convert --list` THEN `km` and `mi` are among the lines it prints.
- WHEN the command is `convert --list` THEN it prints the metric units, then the imperial ones, each group from the smallest: `mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`, `mi`.

### CONV-011 Name the list in the usage error · planned → list-units
The usage error shows both ways to call the command.
- WHEN the command has fewer than three arguments and is not `convert --list` THEN it prints `convert: usage: convert <value> <from> <to> | convert --list` on stderr and exits with 1.
