import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadSpecs, nextId, parseSpec } from '../src/specs.ts';
import { parseOption, parsePlan, parseReview, progress } from '../src/work.ts';
import { tmpdir, write } from './helpers.ts';

const SPEC = '# Auth\nprefix: AUTH\n\n### AUTH-012 Reset by email link\ntext\n\n'
  + '### AUTH-013 Reset by SMS · planned → PROJ-124\n\n### AUTH-014 (removed)\n';

describe('formats', () => {
  let root: string;
  beforeEach(() => { root = tmpdir(); });

  it('reads an option label, its explanation and the recommended mark in both forms', () => {
    expect(parseOption('1. Refuse it (recommended) — print an error and exit with 1'))
      .toEqual({ label: 'Refuse it', explanation: 'print an error and exit with 1', recommended: true });
    expect(parseOption('2. Keep it — the default — no change'))
      .toEqual({ label: 'Keep it', explanation: 'the default — no change', recommended: false });
    expect(parseOption('1. Twilio (recommended): already used for alerts')) // the old mid-line form
      .toEqual({ label: 'Twilio: already used for alerts', explanation: '', recommended: true });
    expect(parseOption('1. Postgres (Recommended)')) // Claude Code's own picker writes it with a capital R
      .toEqual({ label: 'Postgres', explanation: '', recommended: true });
    expect(parseOption('Some text')).toBe(null);
  });

  it('a review record gives verdicts and findings', () => {
    const text = '# A-1 review round 2\nverdict: changes requested\ncommit: ' + 'a'.repeat(40) + '\n'
      + 'date: 2026-11-19 00:20\nrisk: medium\n\n## Reviewers\n'
      + '- fresh-eyes · sonnet · high · changes requested\n'
      + '- security · opus · high · no blocking findings\n'
      + '## Kept\n- should-fix · app/login.py:42 · counter never resets\n'
      + "## Dropped\n- nit · app/login.py:7 · long name — matches the codebase's style\n";
    const r = parseReview('work/A-1/review-2.md', text);
    expect([r.key, r.round, r.verdict]).toEqual(['A-1', 2, 'changes requested']);
    expect(r.reviewers.map((x) => [x.name, x.verdict])).toEqual(
      [['fresh-eyes', 'changes requested'], ['security', 'no blocking findings']]);
    expect(r.kept).toEqual([['should-fix', 'app/login.py:42', 'counter never resets']]);
    expect(r.dropped).toEqual([['nit', 'app/login.py:7', 'long name', "matches the codebase's style"]]);
    expect(r.errors).toEqual([]);
  });

  it('spec headings give id, state and home', () => {
    const reqs = parseSpec(write(root, 'specs/auth.md', SPEC)).requirements;
    expect(reqs.map((r) => [r.id, r.title, r.planned, r.home, r.removed, r.line])).toEqual([
      ['AUTH-012', 'Reset by email link', false, null, false, 4],
      ['AUTH-013', 'Reset by SMS', true, 'PROJ-124', false, 7],
      ['AUTH-014', '', false, null, true, 9]]);
  });

  it('next id does not reuse a removed number', () => {
    write(root, 'specs/auth.md', SPEC);
    expect(nextId(loadSpecs(path.join(root, 'specs')), 'AUTH')).toBe('AUTH-015');
  });

  it('plan tasks and progress', () => {
    const plan = parsePlan(write(root, 'work/PROJ-123/plan.md',
      '# PROJ-123 Password reset\nstatus: building\nsize: normal\nbranch: feat/PROJ-123-reset\n'
      + 'specs: AUTH-012, AUTH-013\napproved: Alex, 2026-11-17\n\n## Tasks\n'
      + '- [x] 1. Token model (AUTH-012)\n- [ ] 2. Email endpoint (AUTH-012)\n'
      + '- [ ] 3. BLOCKED → Q2: SMS sending (AUTH-013)\n'));
    expect([plan.key, plan.status, plan.branch]).toEqual(['PROJ-123', 'building', 'feat/PROJ-123-reset']);
    expect(plan.tasks.map((t) => [t.number, t.done, t.blockedOn])).toEqual(
      [[1, true, null], [2, false, null], [3, false, 'Q2']]);
    expect(progress(plan)).toEqual([1, 1, 1]);
  });
});
