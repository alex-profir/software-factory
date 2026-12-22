/** `value` given in `from`, as a number of `to`. A unit that is not known throws, and so does a temperature with a
 * length. */
export function convert(value, from, to) {
  const temperature = (unit) => Object.hasOwn(TEMPERATURES, unit);
  for (const unit of [from, to]) {
    if (!Object.hasOwn(LENGTHS, unit) && !temperature(unit)) throw new Error(`unknown unit: ${unit}`);
  }
  if (temperature(from) !== temperature(to)) throw new Error(`cannot convert ${from} to ${to}`);
  if (temperature(from)) return convertTemperature(value, from, to);
  return (value * LENGTHS[from]) / LENGTHS[to];
}
