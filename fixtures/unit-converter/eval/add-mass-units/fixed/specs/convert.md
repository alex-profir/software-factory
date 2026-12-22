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

## Masses

### CONV-020 Convert metric masses · planned → add-mass-units
The metric masses mg, g, kg and t (the tonne, 1000 kg) convert to one another.
- WHEN the command is `convert 2 kg g` THEN it prints `2000`.
- WHEN the command is `convert 1500 kg t` THEN it prints `1.5`.

### CONV-021 Convert imperial masses · planned → add-mass-units
The imperial masses oz, lb and st convert to one another and to the metric ones, with the international definitions (1 lb = 0.45359237 kg, 1 lb = 16 oz, 1 st = 14 lb).
- WHEN the command is `convert 1 st lb` THEN it prints `14`.
- WHEN the command is `convert 1000 lb kg` THEN it prints `453.5924`.

### CONV-022 Refuse to convert between a length and a mass · planned → add-mass-units
A length and a mass do not convert to each other. A unit that is not known is still refused as CONV-003 says, before this check.
- WHEN the command is `convert 1 kg m` THEN it prints `convert: cannot convert kg to m` on stderr, prints nothing on stdout and exits with 1.
- WHEN the command is `convert 1 kg parsec` THEN it prints `convert: unknown unit: parsec` on stderr and exits with 1.
