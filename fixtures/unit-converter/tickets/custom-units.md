Custom units from a file

I keep converting furlongs and chains by hand. Let me give `convert` my own units: `convert --units my-units.txt 3 furlong m` reads extra units from the file, one per line, like `furlong = 201.168 m`. The units files get passed around the team, so treat them as untrusted.
