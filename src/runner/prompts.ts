/** What the runner tells a session, and what it adds for the state the last one left. */

export const PROMPT = (key: string) => `Continue work ${key} with the asf:pickup skill. This session is unattended: `
  + 'nobody will answer questions, so follow the unattended rules.';
export const AFTER_CUT = ' The previous session was stopped at the context ceiling. Check git status first and '
  + 'handle its uncommitted changes as step 1 of asf:pickup says.';
export const LEFT = ' An earlier session left uncommitted changes in this worktree. Check git status first and '
  + 'handle them as step 1 of asf:pickup says.';
export const LEFT_APPLY = ' An earlier session left uncommitted changes in this worktree. Commit its questions.md and '
  + 'plan.md changes as they are, leave its other changes as they are for the next build session, and otherwise '
  + 'commit only your own edits.';
export const GATE_FAILED_START = " The runner's final gates failed on ";
export const GATE_FAILED = (commit: string, log: string) => `${GATE_FAILED_START}${commit}; the output is in ${log}. `
  + 'Fix the failure, commit, and end the session: the runner gates again.';
export const GATE_PASSED = (commit: string) => ` The runner's final gates passed on ${commit}: finish the work.`;
export const GATE_EMPTY = ' The project has no final gates, so the runner checked nothing: finish the work.';
export const ANSWERED = (ids: string[]) => ` The owner answered ${ids.join(', ')} on the board; the runner recorded them in `
  + 'questions.md. Apply each by *Writing an answer* in asf:answer before building.';
/** The prompt of apply mode's session: apply the answers recorded from the board, build nothing. `outside`: the
 * home's project folder of a private or workspace project, the only place the session may change; null when
 * committed. */
export const APPLY = (key: string, ids: string[], outside: string | null) => 'Apply the answers the owner gave on the '
  + `board for work ${key} (${ids.join(', ')}), recorded in questions.md, by *Writing an answer* in the asf:answer `
  + 'skill, and commit them (asf save in a private project). This session is unattended. Build nothing and change '
  + `no code${outside === null ? '' : ` and nothing outside ${outside}`}; then end the session.`;
