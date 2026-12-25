/** The final gates of one key's work, run after its sessions. */
import fs from 'node:fs';
import { GateRefused } from '../errors.ts';
import { type Gate, park, runGate, shownFolder, staleReason } from '../gates.ts';
import { type Project, baseConfig, gateExclude } from '../store.ts';
import { leftByRunner } from './locks.ts';
import type { Halt } from './outcome.ts';
import { GATE_EMPTY, GATE_FAILED, GATE_PASSED } from './prompts.ts';

const UNFRESH = 'finished without a fresh gate pass: ';

export interface AfterGate {
  /** how the work ends; null: it goes on */
  stop: Halt | null;
  /** the gate could not run */
  refused: boolean;
  /** what the next session is told */
  note: string;
  /** a gate passed where the last one failed, which counts as progress */
  flipped: boolean;
}

type BaseConfig = ReturnType<typeof baseConfig>;

/** The base config as it is now; null when it cannot be read: the gate then reads it, or refuses with the reason. */
function readBase(wp: Project): BaseConfig | null {
  try {
    return baseConfig(wp);
  } catch (e) {
    if (e instanceof GateRefused) return null;
    throw e;
  }
}

/** Made before the work's first session. */
export class FinalGates {
  wp: Project;
  wt: string;
  key: string;
  attempts: number;
  clock: () => Date;
  signal: AbortSignal | undefined;
  log: (text: string) => void;
  /** the base config before the first session, which every gate uses: a session can commit to the local base branch */
  atStart: BaseConfig | null;
  /** the runner's own last gate here: (commit, passed). Never read from gates.md, which a session can write. */
  record: [string, boolean] | null = null;
  /** the last gate had nothing to run */
  empty = false;
  /** the commit the last gate passed on; null when it failed, or had nothing to run */
  passedOn: string | null = null;
  /** failed gates in a row */
  fails = 0;

  constructor(wp: Project, wt: string, key: string, attempts: number, clock: () => Date,
    signal: AbortSignal | undefined, log: (text: string) => void) {
    this.wp = wp;
    this.wt = wt;
    this.key = key;
    this.attempts = attempts;
    this.clock = clock;
    this.signal = signal;
    this.log = log;
    this.atStart = readBase(wp);
  }

  async run(): Promise<Gate> {
    const { cfg, base } = this.atStart ?? baseConfig(this.wp);
    this.passedOn = null;
    const g = await runGate(this.wp, cfg, this.key, this.clock(), base, this.signal);
    this.passedOn = g.passed && !g.empty ? g.commit : null;
    return g;
  }

  /** Gate, if it is time to, after a session that left the plan at `status`. After one `cut` at the ceiling it does
   * not gate at review or ready: the next session commits first. */
  async after(status: string, cut: boolean): Promise<AfterGate> {
    const { wp, wt, key } = this;
    const stale = this.record?.[1] ? staleReason(wp.repo, gateExclude(wp, key), this.record[0]) : '';
    let fresh = Boolean(this.record?.[1] && !stale);
    const ended = (result: string, why = ''): AfterGate => ({ stop: [result, why], refused: false, note: '', flipped: false });

    if (status === 'parked') return ended('parked');
    if (status === 'done' || status === 'partial') {
      if (fresh || this.record) return fresh ? ended(status) : ended('failed', UNFRESH + (stale || 'the last gate failed'));
      let passed: boolean;
      try { // a session went straight to done: gate once now
        passed = (await this.run()).passed;
      } catch (e) {
        if (e instanceof GateRefused) return ended('failed', UNFRESH + e.message);
        throw e;
      }
      return passed ? ended(status, 'gate run after the finish; its commit is not pushed')
        : ended('failed', UNFRESH + 'the last gate failed');
    }
    let note = '';
    let refused = false;
    let flipped = false;
    if ((status === 'review' || status === 'ready') && !fresh && !cut) {
      let why: string;
      try {
        const g = await this.run();
        flipped = g.passed && this.record !== null && !this.record[1];
        this.record = [g.commit, g.passed];
        this.empty = g.empty;
        this.fails = g.passed ? 0 : this.fails + 1;
        fresh = g.passed;
        why = g.lines.filter((x) => x.startsWith('- fail')).map((x) => x.slice(2)).join('; ');
        note = g.passed ? '' : GATE_FAILED(g.commit.slice(0, 7), `${shownFolder(wp, key)}/gates.log`);
        if (g.lines.some((x) => x.startsWith('- fail · left files'))) fs.writeFileSync(leftByRunner(wt), ''); // the runner's, not the owner's
      } catch (e) { // counts as a failed gate; the cut-session note asks to clean up
        if (!(e instanceof GateRefused)) throw e;
        this.fails += 1;
        refused = true;
        why = e.message;
      }
      this.log(fresh ? this.empty ? 'no final gates: nothing was checked' : 'gates passed' : `gates ${refused ? 'refused' : 'failed'}: ${why}`);
      if (!fresh && this.fails >= this.attempts) {
        try {
          park(wp, baseConfig(wp).cfg, key, why);
        } catch (e) {
          if (e instanceof GateRefused) return ended('failed', `final gates failed ${this.fails} times; ${e.message}`);
          throw e;
        }
        return ended('parked', `final gates failed ${this.fails} times`);
      }
    }
    if (status === 'ready' && fresh && this.record) note = this.empty ? GATE_EMPTY : GATE_PASSED(this.record[0].slice(0, 7));
    return { stop: null, refused, note, flipped };
  }
}
