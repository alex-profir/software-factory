# Convert
prefix: CONV
code: src/units.js, src/cli.js, test/units.test.js, test/cli.test.js

The `convert` command takes a value, the unit it is in and the unit to give it in, and prints the result.

## Reading and printing

### CONV-001 Convert metric lengths
`convert <value> <from> <to>` prints the value in the second unit, for the metric lengths mm, cm, m and km.
- WHEN the command is `convert 5 km m` THEN it prints `5000`.

### CONV-002 Read the value
The value is digits with an optional leading minus sign and optional decimals.
- WHEN the value is anything else, such as `abc`, `1e3` or an empty text, THEN the command prints `convert: not a number: <text>` on stderr and exits with 1.

### CONV-003 Refuse an unknown unit
A unit the command does not know is an error, whichever side of the conversion it is on.
- WHEN a unit is not known THEN the command prints `convert: unknown unit: <unit>` on stderr, prints nothing on stdout and exits with 1.

### CONV-004 Round the result
The result has at most four decimals and no trailing zeros.
- WHEN the exact result is one third THEN the command prints `0.3333`.
- WHEN the result is `2.5000` THEN the command prints `2.5`.

## Imperial lengths

### CONV-005 Convert imperial lengths
The imperial lengths in, ft, yd and mi convert to one another, with the international definitions (1 in = 2.54 cm, 1 ft = 12 in, 1 yd = 3 ft, 1 mi = 1760 yd).
- WHEN the command is `convert 1 mi yd` THEN it prints `1760`.

### CONV-006 Convert between the two systems
A metric length converts to an imperial one and back.
- WHEN the command is `convert 1 mi km` THEN it prints `1.6093`.

## Batches

### CONV-040 Convert the lines of a file
`convert --batch <file>` converts each line of the file, written as the command's own arguments are: `<value> <from> <to>`, separated by spaces or tabs. Each result is what the single conversion prints, one per line, in the order of the file. Empty lines are skipped, and lines may end in CRLF.
- WHEN the file holds `5 km m` and `1 mi yd` THEN it prints `5000`, then `1760`.
- WHEN the file cannot be read THEN the command prints `convert: cannot read <file>` on stderr and exits with 1.

### CONV-041 Report a bad line and go on
A line that cannot be converted does not stop the others. The rules for a value and a unit are those of a single conversion.
- WHEN a line is bad THEN the command prints `convert: line <n>: <error>` on stderr, `<n>` counting every line of the file from 1, converts the lines after it, and exits with 1 at the end.
- WHEN a line does not have exactly three parts THEN its error is `not a conversion: <line>`.
