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

## Listing units

### CONV-010 List the units
`convert --list` prints every unit the command knows, one per line, and exits with 0.
- WHEN the command is `convert --list` THEN `km` and `mi` are among the lines it prints.
- WHEN the command is `convert --list` THEN it prints the metric units, then the imperial ones, each group from the smallest: `mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`, `mi`.

### CONV-011 Name the list in the usage error
The usage error shows both ways to call the command.
- WHEN the command has fewer than three arguments and is not `convert --list` THEN it prints `convert: usage: convert <value> <from> <to> | convert --list` on stderr and exits with 1.
