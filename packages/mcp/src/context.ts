/** Resolve the calling run from the per-run token header and load its dataset. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DEFAULT_SETTINGS, loadInputs, parseSettings, type Dataset, type Results, type RuleSettings } from '@prg/engine';
import type { Store, RunRow, RunStatus } from './db.ts';
import type { ToolContext } from './http.ts';

export const RUN_HEADER = 'x-run-token';

/** A run's token stops working once the run is over, so a leaked token cannot be used later. */
export const FINISHED: ReadonlySet<RunStatus> = new Set(['completed', 'failed', 'cancelled']);

export class RunContext {
  private datasets = new Map<string, { id: string; ds: Dataset }>();

  constructor(readonly store: Store) {}

  run(ctx: ToolContext): RunRow {
    const token = ctx.headers[RUN_HEADER];
    const run = this.store.runByToken(typeof token === 'string' ? token : '');
    if (!run) throw new Error('This tool call is not linked to a Payment Run Guard run (missing or unknown run token).');
    if (FINISHED.has(run.status)) throw new Error(`Refused: run ${run.id} has ${run.status === 'completed' ? 'finished' : run.status === 'failed' ? 'failed' : 'been cancelled'}, so its token no longer works. Nothing was done.`);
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

  /** The rule settings fixed when the run started (the defaults for older runs). */
  settings(run: RunRow): RuleSettings {
    if (!run.settings_json) return DEFAULT_SETTINGS;
    return parseSettings(JSON.parse(run.settings_json)).settings;
  }

  results(runId: string): Results {
    const r = this.store.latestResults<Results>(runId);
    if (!r) throw new Error('No check results yet: call load_inputs, then run_checks.');
    return r;
  }
}
