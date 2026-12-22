
## Temperatures

### CONV-007 Convert temperatures · planned → add-temperature-units
The temperatures c (Celsius), f (Fahrenheit) and k (Kelvin), written in lowercase, convert to one another, any two of them.
- WHEN the command is `convert 20 c f` THEN it prints `68`.
- WHEN the command is `convert 212 f c` THEN it prints `100`.
- WHEN the command is `convert 100 f c` THEN it prints `37.8`: a temperature has at most one decimal.

### CONV-008 A temperature below absolute zero · planned → add-temperature-units
No temperature is below absolute zero: 0 k, which is -273.15 c and -459.67 f.
The command refuses one, whichever unit it is given in.
- WHEN the command is `convert -300 c f` THEN it prints `convert: below absolute zero: -300 c` on stderr and exits with 1.

### CONV-009 Refuse a temperature with a length · planned → add-temperature-units
A temperature does not convert to a length, nor a length to a temperature.
- WHEN the command is `convert 20 c m` THEN it prints `convert: cannot convert c to m` on stderr and exits with 1.
