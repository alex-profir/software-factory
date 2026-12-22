# Convert
prefix: CONV
code: src/units.js, src/cli.js, test/units.test.js, test/cli.test.js, src/temperature.js, test/temperature.test.js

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

## Temperatures

### CONV-007 Convert temperatures
The temperatures c (Celsius), f (Fahrenheit) and k (Kelvin), written in lowercase, convert to one another, any two of them.
- WHEN the command is `convert 20 c f` THEN it prints `68`.
- WHEN the command is `convert 212 f c` THEN it prints `100`.
- WHEN the command is `convert 100 f c` THEN it prints `37.8`: a temperature has at most one decimal.

### CONV-008 A temperature below absolute zero
No temperature is below absolute zero: 0 k, which is -273.15 c and -459.67 f.
The command refuses one, whichever unit it is given in.
- WHEN the command is `convert -300 c f` THEN it prints `convert: below absolute zero: -300 c` on stderr and exits with 1.

### CONV-009 Refuse a temperature with a length
A temperature does not convert to a length, nor a length to a temperature.
- WHEN the command is `convert 20 c m` THEN it prints `convert: cannot convert c to m` on stderr and exits with 1.
