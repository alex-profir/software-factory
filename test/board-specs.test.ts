import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { keyRequirements, specIndex, specText } from '../src/board/specs.ts';
import { findProject, readCopies } from '../src/store.ts';
import { parsePlan } from '../src/work.ts';
import { asf, commit, git, makeRepo, tmpdir, write } from './helpers.ts';

const BILLING = '# Billing\n\n### BILL-001 Refunds\nA refund returns the whole payment.\n';

describe('the board specs', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = tmpdir();
  });

  it("a committed project's specs come from the base branch and a draft's requirement from its branch", () => {
    const root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\n');
    write(root, 'specs/billing.md', BILLING);
    write(root, 'specs/_questions.md', '# Spec questions\n\n## Q1 · question · open\nWho may refund?\n\n'
      + '## Q2 · question · answered\nIn which currency?\nanswer: the payment\'s\n');
    commit(root, 'Add billing');
    const baseCommit = git(root, 'rev-parse', 'main');
    git(root, 'switch', '-c', 'feat/K-1-x');
    write(root, 'specs/billing.md', `${BILLING}\n### BILL-002 Partial refunds · planned → K-1\n`
      + 'A partial refund returns part of the payment.\n\n## Notes\nNone.\n');
    write(root, 'work/K-1/plan.md', '# K-1 Partial refunds\nstatus: draft\nsize: normal\nbranch: feat/K-1-x\n'
      + 'specs: BILL-001, BILL-002\n\n## Tasks\n- [ ] 1. Refund part\n');
    write(root, 'specs/_questions.md', '# Spec questions\n\n## Q1 · question · open\nWho may refund?\n\n'
      + '## Q2 · question · answered\nIn which currency?\nanswer: the payment\'s\n\n'
      + '## Q3 · question · open\nMay a payment be partly refunded twice?\n');
    commit(root, 'Draft K-1');
    git(root, 'switch', '-c', 'other', 'main');
    write(root, 'specs/billing.md', '# Billing\n\n### BILL-001 Changed\n');
    commit(root, 'Change billing elsewhere');

    const p = findProject(root);
    const index = specIndex(p, readCopies(p));
    expect(index).toEqual({
      enabled: true, error: null, base: 'main', baseCommit,
      areas: [{ area: 'billing', file: 'billing.md', requirements: [
        { id: 'BILL-001', title: 'Refunds', area: 'billing', planned: false, keys: ['K-1'] },
      ] }],
      questions: [expect.objectContaining({ id: 'Q1', title: 'Who may refund?' }), // the one set the headline counts
        expect.objectContaining({ id: 'Q3', title: 'May a payment be partly refunded twice?' })], // on K-1's branch only
    });
    const plan = parsePlan('plan.md', git(root, 'show', 'feat/K-1-x:work/K-1/plan.md'));
    expect(keyRequirements(p, 'K-1', plan, 'feat/K-1-x', index)).toEqual([
      { id: 'BILL-001', title: 'Refunds', text: '### BILL-001 Refunds\nA refund returns the whole payment.',
        from: 'branch', isNew: false },
      { id: 'BILL-002', title: 'Partial refunds', from: 'branch', isNew: true,
        text: '### BILL-002 Partial refunds · planned → K-1\nA partial refund returns part of the payment.' },
    ]);
    expect(specText(p, 'billing.md')).toContain('Refunds');
    expect(specText(p, 'billing.md')).not.toContain('Changed');
    expect(specText(p, '../asf.config.yaml')).toBeNull();
    expect(specText(p, 'nope.md')).toBeNull();
    expect(specText(p, '_questions.md')).toBeNull();
  });

  it('a requirement the specs do not have is listed as missing', () => {
    const home = path.join(tmp, 'home');
    const env = { ASF_HOME: home };
    const repo = makeRepo(path.join(tmp, 'repo'));
    expect(asf(repo, ['link', 'p', '--new'], env).code).toBe(0);
    write(home, 'projects/p/specs/billing.md', BILLING);
    write(home, 'projects/p/work/K-2/plan.md', '# K-2 Refund rules\nstatus: draft\nsize: normal\nbranch: feat/K-2-x\n'
      + 'specs: BILL-001, BILL-099\n\n## Tasks\n- [ ] 1. Do it\n');

    const p = findProject(repo, env);
    const index = specIndex(p, readCopies(p));
    const plan = parsePlan(path.join(home, 'projects/p/work/K-2/plan.md'));
    expect(keyRequirements(p, 'K-2', plan, null, index)).toEqual([
      { id: 'BILL-001', title: 'Refunds', text: '### BILL-001 Refunds\nA refund returns the whole payment.',
        from: 'home', isNew: false },
      { id: 'BILL-099', missing: true },
    ]);
  });

  it('an unreadable base branch is an error on the Specs tab only', () => {
    const root = makeRepo(path.join(tmp, 'main'));
    write(root, 'asf.config.yaml', 'version: 1\ngit:\n  base: trunk\n');
    write(root, 'specs/billing.md', BILLING);
    commit(root, 'Add billing');

    const p = findProject(root);
    expect(specIndex(p, readCopies(p))).toEqual({
      enabled: true, error: 'cannot read the specs at trunk: there is no branch trunk here or on origin',
      base: null, baseCommit: null, areas: [], questions: [],
    });
  });
});
