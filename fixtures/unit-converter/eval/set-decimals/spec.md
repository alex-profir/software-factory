
## Decimals

### CONV-050 Set the decimals · planned → set-decimals
`convert --decimals <n> <value> <from> <to>` prints the result with at most `<n>` decimals, without trailing zeros. Without `--decimals`, CONV-004 holds.
- WHEN the command is `convert --decimals 1 1 mi km` THEN it prints `1.6`.
- WHEN `<n>` is not a whole number written in digits THEN the command prints `convert: not a number of decimals: <n>` on stderr and exits with 1.
