/** Resolve the calling run from the per-run token header and load its dataset. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadInputs, type Dataset, type Results } from '@prg/engine';
import type { Store, RunRow } from './db.ts';
import type { ToolContext } from './http.ts';

export const RUN_HEADER = 'x-run-token';

export class RunContext {
  private datasets = new Map<string, { id: string; ds: Dataset }>();

  constructor(readonly store: Store) {}

  run(ctx: ToolContext): RunRow {
    const token = ctx.headers[RUN_HEADER];
    const run = this.store.runByToken(typeof token === 'string' ? token : '');
    if (!run) throw new Error('This tool call is not linked to a Payment Run Guard run (missing or unknown run token).');
    return run;
  }

  /** The run's uploaded files as the engine's file map. */
  files(runId: string): Record<string, string> {
    return Object.fromEntries(this.store.files(runId).map((f) => [f.filename, readFileSync(f.path, 'utf8')]));
  }

  datasetId(runId: string): string {
    const h = createHash('sha256');
    this.store.files(runId).forEach((f) => h.update(`${f.filename}:${f.sha256};`));
    return `ds_${h.digest('hex').slice(0, 12)}`;
  }

  /** Validate + parse (throws ValidationError). Cached per run. */
  load(runId: string): { id: string; ds: Dataset } {
    const cached = this.datasets.get(runId);
    if (cached) return cached;
    const entry = { id: this.datasetId(runId), ds: loadInputs(this.files(runId)) };
    this.datasets.set(runId, entry);
    return entry;
  }

  results(runId: string): Results {
    const r = this.store.latestResults<Results>(runId);
    if (!r) throw new Error('No check results yet: call load_inputs, then run_checks.');
    return r;
  }
}
