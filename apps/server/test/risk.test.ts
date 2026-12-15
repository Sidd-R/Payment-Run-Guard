import { describe, expect, it } from 'vitest';
import { linePoints, RISK, riskLevel, riskReason, vendorRisk, type Flag } from '../src/risk.ts';

const flag = (vendor_id: string, codes: Flag['codes'], payment_date = '2026-12-16', batch_id = 'B1'): Flag => ({ batch_id, run_id: `run-${batch_id}`, payment_date, vendor_id, name: `Vendor ${vendor_id}`, codes });

describe('vendor risk', () => {
  it('scores a line by its strongest rule, not the sum of its rules', () => {
    expect(linePoints(['R5', 'R9'])).toBe(25);
    expect(linePoints(['R1', 'R3'])).toBe(10);
    expect(linePoints(['R8'])).toBe(5);
    expect(linePoints(['C1'])).toBe(0);
    // R10 comes from running a batch again, so it adds no risk.
    expect(linePoints(['R10'])).toBe(0);
    expect(linePoints(['R10', 'R3'])).toBe(5);
  });
  it('adds flagged lines across batches and maps the score to a level', () => {
    const r = vendorRisk([flag('V1', ['R5', 'R9'], '2026-12-16', 'B1'), flag('V1', ['R1'], '2026-12-16', 'B2'), flag('V2', ['R3'])], '2026-12-16');
    expect(r.get('V1')).toMatchObject({ score: 35, level: 'medium', batches: 2, lines: 2, codes: ['R5', 'R9', 'R1'], last_flagged: '2026-12-16' });
    expect(r.get('V2')).toMatchObject({ score: 5, level: 'low' });
    expect(r.has('V3')).toBe(false);
  });
  it('halves a flag every 90 days', () => {
    expect(vendorRisk([flag('V1', ['R4'], '2026-09-17')], '2026-12-16').get('V1')!.score).toBe(13); // 25 x 0.5 = 12.5
    expect(vendorRisk([flag('V1', ['R4'], '2025-12-16')], '2026-12-16').get('V1')!.score).toBe(2);
  });
  it('leaves out the batch under review and batches dated after it', () => {
    const flags = [flag('V1', ['R4'], '2026-12-16', 'THIS'), flag('V1', ['R4'], '2026-12-30', 'LATER'), flag('V1', ['R6'], '2026-12-01', 'BEFORE')];
    const r = vendorRisk(flags, '2026-12-16', 'THIS').get('V1')!;
    expect(r.batches).toBe(1);
    expect(r.codes).toEqual(['R6']);
  });
  it('explains the score: one entry per earlier batch, newest first, with its run and faded points', () => {
    const flags = [flag('V1', ['R9'], '2026-09-17', 'OLD'), flag('V1', ['R5', 'R9'], '2026-12-16', 'NEW'), flag('V1', ['R6'], '2026-12-16', 'NEW')];
    const r = vendorRisk(flags, '2026-12-16').get('V1')!;
    expect(r.history).toEqual([
      { batch_id: 'NEW', run_id: 'run-NEW', payment_date: '2026-12-16', lines: 2, codes: ['R5', 'R9', 'R6'], points: 35 },
      { batch_id: 'OLD', run_id: 'run-OLD', payment_date: '2026-09-17', lines: 1, codes: ['R9'], points: 13 },
    ]);
    expect(r.score).toBe(48); // 25 + 10 + 12.5, rounded once
    expect(riskReason(r)).toBe('R5, R9, R6 in NEW (2026-12-16, 2 lines): 35 points; R9 in OLD (2026-09-17): 13 points');
  });
  it('caps the score at 100 and uses the documented levels', () => {
    expect(vendorRisk(Array.from({ length: 10 }, (_, i) => flag('V1', ['R9'], '2026-12-16', `B${i}`)), '2026-12-16').get('V1')).toMatchObject({ score: 100, level: 'high' });
    expect([riskLevel(RISK.medium - 1), riskLevel(RISK.medium), riskLevel(RISK.high)]).toEqual(['low', 'medium', 'high']);
  });
});
