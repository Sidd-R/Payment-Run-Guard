/**
 * Rule settings: the thresholds a finance team may tune, and the rules it may turn off.
 * Duplicate, bank-detail and vendor-status controls (C1, R1, R2, R4, R5, R7, R10) can never be
 * turned off. The defaults are the published rubric, so a run with default settings is the rubric.
 */
import type { RuleCode } from './types.ts';

export interface RuleSettings {
  /** R3: same amount paid within this many days before the payment date. */
  r3Days: number;
  /** R5: bank change within this many days before the payment date, not verified by callback. */
  r5Days: number;
  /** R8: amount above this multiple of the vendor's median. */
  r8Multiple: number;
  /** R8: the vendor needs at least this many past payments. */
  r8MinHistory: number;
  /** R9: sender domain at most this many character edits from the real one. */
  r9MaxDistance: number;
  /** Pattern score (advisory) at which a line is marked unusual. */
  unusualScore: number;
  /** Optional rules that are turned off. */
  off: RuleCode[];
}

export const DEFAULT_SETTINGS: RuleSettings = { r3Days: 7, r5Days: 30, r8Multiple: 3, r8MinHistory: 3, r9MaxDistance: 2, unusualScore: 50, off: [] };

/** Rules a team may turn off. Everything else is a core payment control. */
export const OPTIONAL_RULES: RuleCode[] = ['R3', 'R6', 'R8', 'R9'];

type NumberKey = Exclude<keyof RuleSettings, 'off'>;

/** Allowed range and step of each number, with the words used in the settings page and the change log. */
export const SETTING_FIELDS: Array<{ key: NumberKey; rule: RuleCode | 'score'; label: string; unit: string; min: number; max: number; step: number }> = [
  { key: 'r3Days', rule: 'R3', label: 'Same amount paid within', unit: 'days', min: 1, max: 30, step: 1 },
  { key: 'r5Days', rule: 'R5', label: 'Unverified bank change within', unit: 'days', min: 7, max: 180, step: 1 },
  { key: 'r8Multiple', rule: 'R8', label: 'Amount above the median by', unit: 'times', min: 2, max: 10, step: 0.5 },
  { key: 'r8MinHistory', rule: 'R8', label: 'Past payments needed for R8', unit: 'payments', min: 2, max: 12, step: 1 },
  { key: 'r9MaxDistance', rule: 'R9', label: 'Lookalike domain, at most', unit: 'characters different', min: 1, max: 3, step: 1 },
  { key: 'unusualScore', rule: 'score', label: 'Mark a line unusual at pattern score', unit: 'of 100', min: 30, max: 90, step: 5 },
];

/** Settings from storage or a request, with every problem listed. Unknown keys are ignored. */
export function parseSettings(input: unknown): { settings: RuleSettings; problems: string[] } {
  const src = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const settings: RuleSettings = { ...DEFAULT_SETTINGS, off: [] };
  for (const f of SETTING_FIELDS) {
    if (src[f.key] === undefined) continue;
    const n = Number(src[f.key]);
    const onStep = Math.abs(Math.round((n - f.min) / f.step) * f.step - (n - f.min)) < 1e-9;
    if (!Number.isFinite(n) || n < f.min || n > f.max || !onStep) problems.push(`${f.label}: give a number from ${f.min} to ${f.max}${f.step === 1 ? '' : ` in steps of ${f.step}`}.`);
    else settings[f.key] = n;
  }
  if (src.off !== undefined) {
    const off = Array.isArray(src.off) ? src.off.map(String) : [];
    const core = off.filter((c) => !OPTIONAL_RULES.includes(c as RuleCode));
    if (!Array.isArray(src.off) || core.length) problems.push(core.length ? `${core.join(', ')} cannot be turned off: only ${OPTIONAL_RULES.join(', ')} can.` : 'off must be a list of rule codes.');
    else settings.off = [...new Set(off as RuleCode[])].sort((a, b) => OPTIONAL_RULES.indexOf(a) - OPTIONAL_RULES.indexOf(b));
  }
  return { settings, problems };
}

/** One sentence per difference between two settings, e.g. "R3 same amount paid within: 7 → 14 days". */
export function settingsChanges(from: RuleSettings, to: RuleSettings): string[] {
  const out: string[] = [];
  for (const f of SETTING_FIELDS) {
    if (from[f.key] !== to[f.key]) out.push(`${f.rule === 'score' ? 'Pattern score' : f.rule}: ${f.label.toLowerCase()} ${from[f.key]} → ${to[f.key]} ${f.unit}`);
  }
  for (const code of OPTIONAL_RULES) {
    const was = !from.off.includes(code);
    const now = !to.off.includes(code);
    if (was !== now) out.push(`${code} turned ${now ? 'on' : 'off'}`);
  }
  return out;
}

export const isDefaultSettings = (s: RuleSettings): boolean => settingsChanges(DEFAULT_SETTINGS, s).length === 0;
