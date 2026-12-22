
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
