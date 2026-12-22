/** Small text helpers. */

/** A config or header value as a message quotes it. */
export function literal(value: unknown): string {
  return value === undefined ? 'nothing' : JSON.stringify(value);
}

/** Split at `sep`, at most `max` times; the rest stays whole in the last part. */
export function splitMax(text: string, sep: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (out.length < max) {
    const at = rest.indexOf(sep);
    if (at < 0) break;
    out.push(rest.slice(0, at));
    rest = rest.slice(at + sep.length);
  }
  out.push(rest);
  return out;
}
