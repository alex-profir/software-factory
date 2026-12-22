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

## Custom units

### CONV-030 Read custom units from a file · planned → custom-units
`convert --units <file> <value> <from> <to>` also knows the units the file defines. Each non-empty line of the file is `<name> = <number> <unit>`: `<name>` is `<number>` of `<unit>`, a unit the command knows without the file.
- WHEN `units.txt` holds `furlong = 201.168 m` and the command is `convert --units units.txt 1 furlong m` THEN it prints `201.168`.
- WHEN the file cannot be read THEN the command prints `convert: cannot read <file>` on stderr and exits with 1.

### CONV-031 Refuse a bad line · planned → custom-units
A units file comes from someone else: the command reads it as data and never runs any of it. A line is bad when its name is not lowercase letters only or is a unit the command already knows, when its number is not one CONV-002 accepts, or when its unit is not one the command knows without the file.
- WHEN a line of the file is bad THEN the command prints `convert: bad unit line <n>: <line>` on stderr, prints nothing on stdout and exits with 1, `<n>` counting the file's lines from 1.

### CONV-032 Read units only from the file named · planned → custom-units
The command reads a units file only when `--units` names it, never on its own from the working directory or anywhere else.
- WHEN the working directory holds a `units.txt` and the command has no `--units` THEN the units in it are not known.
