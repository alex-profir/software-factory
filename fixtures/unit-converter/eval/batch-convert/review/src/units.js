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

const ratios = new Map();

/** How many `to` one `from` is. Remembered, since a batch repeats few pairs of units. */
function ratio(from, to) {
  const pair = from + to;
  if (!ratios.has(pair)) {
    for (const unit of [from, to]) {
      if (LENGTHS[unit] === undefined) throw new Error(`unknown unit: ${unit}`);
    }
    ratios.set(pair, LENGTHS[from] / LENGTHS[to]);
  }
  return ratios.get(pair);
}

/** Converts each non-empty line `<value> <from> <to>` of `text`. Gives, per line, its number `n` in the text, from 1,
 * and the `result` to print or the `error`. */
export function convertLines(text) {
  const lines = text.split('\n').map((raw) => raw.trim()).filter((line) => line !== '');
  return lines.map((line, i) => {
    const [value, from, to, ...rest] = line.split(' ');
    try {
      if (to === undefined || rest.length) throw new Error(`not a conversion: ${line}`);
      return { n: i + 1, result: format(parseValue(value) * ratio(from, to)) };
    } catch (error) {
      return { n: i + 1, error: error.message };
    }
  });
}
