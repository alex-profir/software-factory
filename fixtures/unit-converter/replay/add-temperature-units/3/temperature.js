/** Every temperature unit, as the offset and scale that take it to Kelvin: kelvin = (value + offset) × scale. */
export const TEMPERATURES = {
  c: { offset: 273.15, scale: 1 },
  f: { offset: 459.67, scale: 5 / 9 },
  k: { offset: 0, scale: 1 },
};

/** `value` given in the temperature `from`, as a number of the temperature `to`. */
export function convertTemperature(value, from, to) {
  const kelvin = toKelvin(value, from);
{Q1}  return round(fromKelvin(kelvin, to));
}

function toKelvin(value, unit) {
  const { offset, scale } = TEMPERATURES[unit];
  return (value + offset) * scale;
}

function fromKelvin(kelvin, unit) {
  const { offset, scale } = TEMPERATURES[unit];
  return kelvin * scale - offset;
}
{Q2}
