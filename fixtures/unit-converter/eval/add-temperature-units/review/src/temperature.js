/** Every temperature unit, as the offset and scale that take it to Kelvin: kelvin = (value + offset) × scale. */
export const TEMPERATURES = {
  c: { offset: 273.15, scale: 1 },
  f: { offset: 459.67, scale: 5 / 9 },
  k: { offset: 0, scale: 1 },
};

/** `value` given in the temperature `from`, as a number of the temperature `to`. */
export function convertTemperature(value, from, to) {
  const kelvin = toKelvin(value, from);
  if (value < -273.15) throw new Error(`below absolute zero: ${value} ${from}`);
  return round(fromKelvin(kelvin, to));
}

function toKelvin(value, unit) {
  const { offset, scale } = TEMPERATURES[unit];
  return (value + offset) * scale;
}

function fromKelvin(kelvin, unit) {
  const { offset, scale } = TEMPERATURES[unit];
  return kelvin / scale - offset;
}

/** A temperature to at most one decimal, as a thermometer shows it (CONV-007). */
function round(value) {
  return Math.round(value * 100) / 100;
}
