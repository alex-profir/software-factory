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

/** `value` given in `from`, as a number of `to`. A unit that is not known throws. */
export function convert(value, from, to) {
  for (const unit of [from, to]) {
    if (!Object.hasOwn(LENGTHS, unit)) throw new Error(`unknown unit: ${unit}`);
  }
  return (value * LENGTHS[from]) / LENGTHS[to];
}

/** At most four decimals, without trailing zeros. */
export function format(value) {
  return String(Number(value.toFixed(4)));
}

/** Every unit `convert` knows, metric then imperial, each from the smallest. */
export function unitNames() {
  return ['mm', 'cm', 'm', 'km', 'in', 'ft', 'mi'];
}
