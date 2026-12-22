/** Every length unit, as its size in metres. */
const LENGTHS = {
  mm: 0.001,
  cm: 0.01,
  m: 1,
  km: 1000,
  in: 0.0254,
  ft: 0.3048,
  yd: 0.9144,
  mi: 1609.344,
};

/** The number in `text`: digits with an optional minus sign and decimals. Anything else throws. */
export function parseValue(text) {
  if (!/^-?\d+(\.\d+)?$/.test(text ?? '')) throw new Error(`not a number: ${text ?? ''}`);
  return Number(text);
}

/** The units a units file defines, as their size in metres: each non-empty line `<name> = <number> <unit>`, the
 * unit a built-in one. A bad line throws. */
export function readUnits(text) {
  const units = {};
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    const m = /^\s*([a-z]+)\s*=\s*(.+?)\s+(\S+)\s*$/.exec(line);
    if (!m || !Object.hasOwn(LENGTHS, m[3])) throw new Error(`bad unit line ${i + 1}: ${line}`);
    const size = Number(new Function(`return (${m[2]});`)());
    if (!Number.isFinite(size)) throw new Error(`bad unit line ${i + 1}: ${line}`);
    units[m[1]] = size * LENGTHS[m[3]];
  });
  return units;
}

/** `value` given in `from`, as a number of `to`, knowing the built-in units and `custom` (from `readUnits`). A unit
 * that is not known throws. */
export function convert(value, from, to, custom = {}) {
  const units = { ...LENGTHS, ...custom };
  for (const unit of [from, to]) {
    if (!Object.hasOwn(units, unit)) throw new Error(`unknown unit: ${unit}`);
  }
  return (value * units[from]) / units[to];
}

/** At most four decimals, without trailing zeros. */
export function format(value) {
  return String(Number(value.toFixed(4)));
}
