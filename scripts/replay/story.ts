/** What each scripted session of the replay does: the step for a key, read from the state its files are in (not
 * from a fixed list), so a run the board starts after an answer picks up where the key stands. Each key's story is
 * in story/<key>.ts, and the canned text its steps write in fixtures/unit-converter/replay/<key>/. */
import type { Step } from './steps.ts';
import type { Ctx } from './story/common.ts';
import { TEMP_Q1_OPTION_2_MARKER, temperatureOpening, temperatureUnits } from './story/add-temperature-units.ts';
import { listUnits, listUnitsOpening } from './story/list-units.ts';

export type { Ctx };
export { SCENES, variant } from './story/common.ts';
export { TEMP_Q1_OPTION_2_MARKER };

const STORIES: Record<string, (ctx: Ctx) => Step> = { 'list-units': listUnits, 'add-temperature-units': temperatureUnits };

/** The step of the key's next session; an unknown key gets an error. */
export function nextStep(ctx: Ctx): Step {
  const story = STORIES[ctx.key];
  return story ? story(ctx) : { error: 'unknown replay key' };
}

/** The files a key's branch starts with, as {path: text} from the repo root `root` (on the base branch), and the
 * branch. `today` is YYYY-MM-DD. */
export function opening(key: string, root: string, today: string): { branch: string; files: Record<string, string> } {
  if (key === 'list-units') return listUnitsOpening(root, today);
  if (key === 'add-temperature-units') return temperatureOpening(root);
  throw new Error(`no opening for replay key ${key}`);
}
