/** The board's three font families, as @font-face rules with the files inside them: the page is served as one
 * document and asks for nothing else (a font request could not send the board's token). */
import fs from 'node:fs';
import path from 'node:path';

/** [family, folder under assets/fonts, weights the variable file holds] */
const FAMILIES = [
  ['Space Grotesk', 'space-grotesk', '300 700'],
  ['Schibsted Grotesk', 'schibsted-grotesk', '400 900'],
  ['JetBrains Mono', 'jetbrains-mono', '100 800'],
];

const SUBSETS = [
  ['latin-ext', 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF'],
  ['latin', 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'],
];

/** A <style> with a face for every font file under `assets`; a missing file is left to the page's fallback fonts. */
export function fontStyle(assets: string): string {
  const faces: string[] = [];
  for (const [family, folder, weights] of FAMILIES) {
    for (const [subset, range] of SUBSETS) {
      let data: Buffer;
      try {
        data = fs.readFileSync(path.join(assets, 'fonts', folder, `${subset}.woff2`));
      } catch {
        continue;
      }
      faces.push(`@font-face{font-family:"${family}";font-style:normal;font-weight:${weights};font-display:swap;`
        + `src:url(data:font/woff2;base64,${data.toString('base64')}) format("woff2");unicode-range:${range}}`);
    }
  }
  return faces.length ? `<style>\n${faces.join('\n')}\n</style>` : '';
}
