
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
