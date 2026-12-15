import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadInputs, parseCsv, runChecks } from '@prg/engine';
import { AUDIT_COLUMNS, auditFileName, buildAuditCsv, csvCell } from '../src/audit.ts';
import { ROOT } from '../src/config.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';

const results = runChecks(loadInputs(readCaseDir(join(ROOT, 'samples', 'hard-1'))));
const run = { id: 'abcdef12-3456', model: 'm', created_at: '2026-12-15T08:00:00.000Z', finished_at: null, status: 'completed' };
const rows = (csv: string): Record<string, string>[] => {
  const [head, ...body] = parseCsv(csv.replace(/^﻿/, ''));
  return body.map((r) => Object.fromEntries(head!.cells.map((h, i) => [h, r.cells[i] ?? ''])));
};

describe('audit CSV', () => {
  it('quotes cells and neutralises spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, "b"')).toBe('"a, ""b"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('+91 98')).toBe("'+91 98");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
  });

  it('has a BOM, the header row and one row per line with reasons, sources and payments', () => {
    const csv = buildAuditCsv({
      run, results, notes: { V101: 'Lookalike bank-change email.' }, risk: { V101: { score: 35, level: 'medium', history: [{ batch_id: 'PRB-OLD', run_id: 'r0', payment_date: '2026-12-01', lines: 1, codes: ['R4'], points: 35 }] } },
      approvals: [
        { id: 'a1', tool: 'release_payment_batch', args: { line_nos: [2, 3] }, status: 'rejected', decided_at: '2026-12-15T08:01:00.000Z' },
        { id: 'a2', tool: 'release_payment_batch', args: { line_nos: [2] }, status: 'used', decided_at: '2026-12-15T08:02:00.000Z' },
      ],
      payments: [{ receipt_id: 'PAY-1', line_no: 2, created_at: '2026-12-15T08:02:01.000Z', rail: 'mock', status: 'PAID' }],
    });
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.split('\r\n')[0]).toBe(`﻿${AUDIT_COLUMNS.join(',')}`);
    const r = rows(csv);
    expect(r).toHaveLength(12);
    expect(r[0]).toMatchObject({ line_no: '1', outcome: 'HOLD', codes: 'R5 R9', amount_inr: '420000.00', source: 'payment_batch.csv:2', vendor_risk: 'medium (35)', vendor_risk_reason: 'R4 in PRB-OLD (2026-12-01): 35 points', investigator_note: 'Lookalike bank-change email.' });
    expect(r[0]!.reasons).toMatch(/^R5: .* \| R9: Email emails\/02_bank_change.txt/);
    expect(r[0]!.reason_sources).toContain('emails/02_bank_change.txt:1#From');
    expect(r[1]).toMatchObject({ release_approval: 'approved', approval_decided_at: '2026-12-15T08:02:00.000Z', receipt_id: 'PAY-1', payout_rail: 'mock', payout_status: 'PAID' });
    expect(r[2]).toMatchObject({ release_approval: 'rejected', receipt_id: '' });
    expect(r[2]!.notes).toContain('R8 not applied');
  });

  it('puts the stop reason on every line of a stopped batch', () => {
    const stopped = runChecks(loadInputs(readCaseDir(join(ROOT, 'samples', 'hard-2'))));
    const r = rows(buildAuditCsv({ run, results: stopped, notes: {}, approvals: [], payments: [] }));
    expect(r.every((x) => x.outcome === 'STOP' && (x.notes ?? '').startsWith('The batch adds up to'))).toBe(true);
  });

  it('builds a safe file name', () => {
    expect(auditFileName('PRB/2026 W51', 'abcdef12-3456')).toBe('PRB_2026_W51-abcdef12-audit.csv');
  });
});
