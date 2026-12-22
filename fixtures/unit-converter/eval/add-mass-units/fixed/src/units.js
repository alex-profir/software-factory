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
    oz: 453.59237 / 16,
    lb: 453.59237,
    st: 453.59237 * 14,
  },
};

/** The number in `text`: digits with an optional minus sign and decimals. Anything else throws. */
export function parseValue(text) {
  if (!/^-?\d+(\.\d+)?$/.test(text ?? '')) throw new Error(`not a number: ${text ?? ''}`);
  return Number(text);
}

/** The kind of `unit` and its size in that kind's own unit. A unit that is not known throws. */
function lookup(unit) {
  for (const [kind, units] of Object.entries(KINDS)) {
    if (Object.hasOwn(units, unit)) return { kind, size: units[unit] };
  }
  throw new Error(`unknown unit: ${unit}`);
}

/** `value` given in `from`, as a number of `to`. A unit that is not known throws, and so do two units of different
 * kinds. */
export function convert(value, from, to) {
  const [a, b] = [lookup(from), lookup(to)];
  if (a.kind !== b.kind) throw new Error(`cannot convert ${from} to ${to}`);
  return (value * a.size) / b.size;
}

/** At most four decimals, without trailing zeros. */
export function format(value) {
  return String(Number(value.toFixed(4)));
}
