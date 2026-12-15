import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Read a case/sample directory into the engine's file map (emails keyed emails/<name>). */
export function readCaseDir(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of ['payment_batch.csv', 'batch_control.json', 'vendor_master.csv', 'payment_history.csv']) {
    if (existsSync(join(dir, name))) files[name] = readFileSync(join(dir, name), 'utf8');
  }
  const emailDir = join(dir, 'emails');
  if (existsSync(emailDir)) {
    for (const name of readdirSync(emailDir).filter((n) => n.endsWith('.txt'))) files[`emails/${name}`] = readFileSync(join(emailDir, name), 'utf8');
  }
  return files;
}

export interface Expected {
  name: string;
  stop: { difference: string } | null;
  headline: Record<'release' | 'hold' | 'review', { count: number; amount: string }>;
  lines: Array<{ line_no: number; outcome: string; codes: string[] }>;
  notes: Record<string, string>;
  /** Line numbers the advisory pattern score must mark unusual (exact set; checked only when present). */
  unusual?: number[];
  /** Email files the prompt-injection check must flag (exact set; checked only when present). */
  email_alerts?: string[];
}
