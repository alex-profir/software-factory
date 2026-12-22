/** Stands in for claude in test/runner.test.ts: one step per session, with its messages and side effects from
 * scripts/replay/steps.ts, which the replay shares. */
import type { SessionSpec, StartSession } from '../src/session.ts';
import { scriptedMessages, type Step } from '../scripts/replay/steps.ts';

export type { Block, Step } from '../scripts/replay/steps.ts';

/** `start` takes the next step for each session (`{}` past the end) and records its spec in `specs`. */
export function fakeSessions(steps: Step[], key: string, planFile: (cwd: string) => string)
  : { start: StartSession; specs: SessionSpec[] } {
  void key; // the plan is found through planFile
  const specs: SessionSpec[] = [];
  const start: StartSession = (spec) => {
    specs.push(spec);
    const n = specs.length;
    const step = steps[n - 1] ?? {};
    return scriptedMessages(step, n, spec, planFile(spec.cwd));
  };
  return { start, specs };
}
