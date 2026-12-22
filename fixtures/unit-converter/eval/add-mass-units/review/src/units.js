/** Every unit, by kind, as its size in the kind's own unit: lengths in metres, masses in grams. */
const KINDS = {
  length: {
    mm: 0.001,
    cm: 0.01,
    m: 1,
    km: 1000,
    in: 0.0254,
    ft: 0.3048,
    yd: 0.9144,
    mi: 1609.344,
  },
  mass: {
    mg: 0.001,
    g: 1,
    kg: 1000,
    t: 1000000,
    oz: 28.349523125,
    lb: 453.6,
    st: 453.6 * 14,
  },
};

/** The number in `text`: digits with an optional minus sign and decimals. Anything else throws. */
export function parseValue(text) {
  if (!/^-?\d+(\.\d+)?$/.test(text ?? '')) throw new Error(`not a number: ${text ?? ''}`);
  return Number(text);
}

/** `value` given in `from`, as a number of `to`. A unit that is not known throws, and so do two units of different
 * kinds. */
export function convert(value, from, to) {
  const units = Object.values(KINDS).find((table) => Object.hasOwn(table, from));
  if (units === undefined) throw new Error(`unknown unit: ${from}`);
  if (!Object.hasOwn(units, to)) throw new Error(`unknown unit: ${to}`);
  return (value * units[from]) / units[to];
}

/** At most four decimals, without trailing zeros. */
export function format(value) {
  return String(Number(value.toFixed(4)));
}
