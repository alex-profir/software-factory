
## Batches

### CONV-040 Convert the lines of a file · planned → batch-convert
`convert --batch <file>` converts each line of the file, written as the command's own arguments are: `<value> <from> <to>`, separated by spaces or tabs. Each result is what the single conversion prints, one per line, in the order of the file. Empty lines are skipped, and lines may end in CRLF.
- WHEN the file holds `5 km m` and `1 mi yd` THEN it prints `5000`, then `1760`.
- WHEN the file cannot be read THEN the command prints `convert: cannot read <file>` on stderr and exits with 1.

### CONV-041 Report a bad line and go on · planned → batch-convert
A line that cannot be converted does not stop the others. The rules for a value and a unit are those of a single conversion.
- WHEN a line is bad THEN the command prints `convert: line <n>: <error>` on stderr, `<n>` counting every line of the file from 1, converts the lines after it, and exits with 1 at the end.
- WHEN a line does not have exactly three parts THEN its error is `not a conversion: <line>`.
