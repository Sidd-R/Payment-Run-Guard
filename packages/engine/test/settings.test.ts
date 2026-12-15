import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { DEFAULT_SETTINGS, loadInputs, NO_EMAILS_NOTE, parseSettings, runChecks, settingsChanges, validateDraft, type RuleSettings } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ds = (name: string) => loadInputs(readCaseDir(join(ROOT, 'tests', 'cases', name)));
const line = (r: ReturnType<typeof runChecks>, n: number) => r.lines.find((l) => l.line_no === n)!;
const withSettings = (patch: Partial<RuleSettings>): RuleSettings => ({ ...DEFAULT_SETTINGS, ...patch });

describe('rule settings', () => {
  it('validates ranges and steps, and keeps core rules on', () => {
    expect(parseSettings({ r3Days: 14, off: ['R9'] })).toEqual({ settings: withSettings({ r3Days: 14, off: ['R9'] }), problems: [] });
    expect(parseSettings({ r8Multiple: 2.5 }).problems).toEqual([]);
    expect(parseSettings({ r8Multiple: 2.3 }).problems[0]).toMatch(/steps of 0.5/);
    expect(parseSettings({ r3Days: 0 }).problems[0]).toMatch(/from 1 to 30/);
    expect(parseSettings({ off: ['R1', 'R4'] }).problems[0]).toBe('R1, R4 cannot be turned off: only R3, R6, R8, R9 can.');
    expect(parseSettings(null).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('describes each change in words', () => {
    expect(settingsChanges(DEFAULT_SETTINGS, withSettings({ r3Days: 14, off: ['R9'] }))).toEqual([
      'R3: same amount paid within 7 → 14 days',
      'R9 turned off',
    ]);
  });

  it('the defaults reproduce the rubric and are recorded on the results', () => {
    const r = runChecks(ds('hard-combo'));
    expect(r.settings).toEqual(DEFAULT_SETTINGS);
    expect(line(r, 8).codes).toEqual(['R3']);
  });

  it('a narrower R3 window drops the near-duplicate; a turned-off rule is not checked and the run says so', () => {
    expect(line(runChecks(ds('hard-combo'), [], withSettings({ r3Days: 4 })), 8).outcome).toBe('RELEASE');
    const off = runChecks(ds('hard-combo'), [], withSettings({ off: ['R6', 'R9'] }));
    expect(line(off, 1).codes).toEqual(['R5']);
    expect(line(off, 11).outcome).toBe('RELEASE');
    expect(off.run_notes).toContain('R6, R9 are turned off in Rule settings, so they were not checked.');
    expect(off.run_notes).not.toContain(NO_EMAILS_NOTE);
  });

  it('R8 uses the chosen multiple, in its reason too, and a draft may quote it', () => {
    const base = runChecks(ds('r8-amount-spike'));
    const flagged = base.lines.find((l) => l.codes.includes('R8'))!;
    const looser = runChecks(ds('r8-amount-spike'), [], withSettings({ r8Multiple: 10 }));
    expect(line(looser, flagged.line_no).codes).not.toContain('R8');
    const tighter = runChecks(ds('r8-amount-spike'), [], withSettings({ r8Multiple: 2.5 }));
    expect(line(tighter, flagged.line_no).hits.find((h) => h.code === 'R8')!.reason).toMatch(/more than 2.5 times the median/);
    expect(validateDraft(`Line ${flagged.line_no} is over 2.5 times the median.`, tighter).ok).toBe(true);
  });
});

describe('evidence', () => {
  it('R1 sets the line beside the earlier payment, invoice equal once normalised', () => {
    const e = line(runChecks(ds('hard-combo')), 6).hits[0]!.evidence!;
    expect(e.columns[1]).toMatch(/^Paid before · history row \d+$/);
    expect(e.rows[0]).toMatchObject({ label: 'Invoice', match: 'same-normalised' });
  });

  it('R4 compares masked accounts with the master; R6 names the expected check character', () => {
    const r4 = runChecks(ds('r4-bank-mismatch'));
    const ev = line(r4, 3).hits.find((h) => h.code === 'R4')!.evidence!;
    expect(ev.columns).toEqual(['This line', expect.stringMatching(/^Vendor master · row \d+$/)]);
    const acct = ev.rows.find((x) => x.label === 'Bank account')!;
    expect(acct.match).toBe('differs');
    expect(acct.values.every((v) => v.startsWith('••••'))).toBe(true);
    const r6 = runChecks(ds('r6-invalid-gstin'));
    const problem = line(r6, 2).hits[0]!.evidence!.rows.find((x) => x.label === 'Problem')!.values[0];
    expect(problem).toMatch(/^Last character should be [0-9A-Z], found [0-9A-Z]$|^\d+ characters; a GSTIN is 15/);
  });

  it('R2 compares the repeat with the first line; R7 shows the vendor status', () => {
    const r2 = runChecks(ds('r2-duplicate-in-batch'));
    expect(line(r2, 13).hits.find((h) => h.code === 'R2')!.evidence!.columns[1]).toMatch(/^Line \d+ · row \d+$/);
    const r7 = runChecks(ds('r7-vendor-status'));
    expect(line(r7, 6).hits[0]!.evidence!.rows[0]!.label).toMatch(/Status|Vendor id/);
  });
});
