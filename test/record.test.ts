import { describe, expect, it } from 'vitest';
import { recordAnswer } from '../src/record.ts';

const plan = (status: string) => `# AB-1 Refunds
status: ${status}
size: normal

## Tasks
- [x] 1. Add the form
- [ ] 2. BLOCKED → Q1: Add refunds
- [ ] 3. BLOCKED → Q2: Add notes
`;
const questions = `## Q1 · question · open
touches: AB-001
blocks: 2
Refund or refuse?
1. Refuse (recommended)

## Q2 · assumption · open
touches: AB-002
blocks: 3
Notes are plain text.
`;
const owner = { name: 'Owner', date: '2026-11-24' };

describe('recordAnswer', () => {
  it('recording an answer settles the item, unblocks its tasks, and unparks only when nothing is left blocked', () => {
    const first = recordAnswer(questions, plan('parked'), null, { id: 'Q1', verdict: 'answered', text: 'refuse', ...owner })!;
    expect(first.freed).toEqual([2]);
    expect(first.reopened).toBe(false);
    expect(first.questions).toBe(questions
      .replace('## Q1 · question · open', '## Q1 · question · answered')
      .replace('1. Refuse (recommended)\n', '1. Refuse (recommended)\nanswer: refuse — Owner, 2026-11-24\n'));
    expect(first.plan).toBe(plan('parked').replace('BLOCKED → Q1: Add refunds', 'Add refunds'));

    const second = recordAnswer(first.questions, first.plan, null, { id: 'Q2', verdict: 'confirmed', text: '', ...owner })!;
    expect(second.freed).toEqual([3]);
    expect(second.plan).toBe(`# AB-1 Refunds
status: building
size: normal

## Tasks
- [x] 1. Add the form
- [ ] 2. Add refunds
- [ ] 3. Add notes
`);
    expect(second.questions).toContain('## Q2 · assumption · confirmed\n');
    expect(second.questions.endsWith('Notes are plain text.\nanswer: kept — Owner, 2026-11-24\n')).toBe(true);

    expect(recordAnswer(first.questions, first.plan, null, { id: 'Q1', verdict: 'answered', text: 'again', ...owner })).toBeNull();
  });

  it('confirming clears the report marker and overturning reopens a finished plan', () => {
    const report = '# AB-1 Refunds\nstatus: done\n\n## Assumptions\n- notes are plain text · unconfirmed (Q2)\n- other · unconfirmed (Q3)\n';
    const done = plan('done').replace(/BLOCKED → Q\d: /g, '');
    const confirmed = recordAnswer(questions, done, report, { id: 'Q2', verdict: 'confirmed', text: '', ...owner })!;
    expect(confirmed.report).toBe(report.replace(' · unconfirmed (Q2)', ''));
    expect(confirmed.plan).toBe(done);
    expect(confirmed.reopened).toBe(false);

    const overturned = recordAnswer(questions, done, report, { id: 'Q2', verdict: 'overturned', text: 'use markdown', ...owner })!;
    expect(overturned.plan).toBe(done.replace('status: done', 'status: building'));
    expect(overturned.reopened).toBe(true);
    expect(overturned.report).toBe(report);
  });

  it('keeps CRLF line endings and a missing final newline', () => {
    const crlf = questions.replace(/\n/g, '\r\n').trimEnd();
    const got = recordAnswer(crlf, plan('parked').replace(/\n/g, '\r\n'), null, { id: 'Q2', verdict: 'confirmed', text: '', ...owner })!;
    expect(got.questions).toBe(crlf.replace('assumption · open', 'assumption · confirmed')
      + '\r\nanswer: kept — Owner, 2026-11-24');
    expect(got.plan).toBe(plan('parked').replace(/\n/g, '\r\n').replace('BLOCKED → Q2: ', ''));
  });
});
