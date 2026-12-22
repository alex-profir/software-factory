/** What the board offers for answering an item: the three ways, which one it recommends and why. Pure: the
 * server gathers the facts and the drawer shows the result. */
export type Way = 'record' | 'apply' | 'claude';
export interface Offer { recommended: Way; why: string; notes: Partial<Record<Way, string>> }

/** The recommended way for the items of a key, the first matching case. `heldBy`: the main checkout, when it holds
 * the key's branch (the runner refuses to build there), or null. `gatesEmpty`: the project's `gates.every` and
 * `gates.final` are both empty, the one case in which the plan has a gates task that only a session may build. */
export function offer(o: { key: string; status: string; heldBy: string | null; gatesEmpty: boolean }): Offer {
  const { key } = o;
  if (o.status === 'draft' && o.heldBy) {
    const refused = `refused while ${key} is checked out in ${o.heldBy}`;
    return { recommended: 'claude', why: `${key} is checked out in ${o.heldBy}; answer there with asf:answer`,
      notes: { record: refused, apply: refused } };
  }
  if (o.status === 'draft') {
    return { recommended: 'apply', why: 'you approve a draft by reading its spec changes, so apply the answer first',
      notes: { record: 'the spec change waits until the draft is built, after approval' } };
  }
  if (o.gatesEmpty) {
    return { recommended: 'claude', why: 'its plan sets the gates, which only a session may build',
      notes: { record: 'recorded; nothing builds until you resume it in a session' } };
  }
  return { recommended: 'record', why: `${key}'s next session applies it`,
    notes: { apply: 'one session now, then building goes on' } };
}
