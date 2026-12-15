import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadInputs, runChecks, type Results } from '@prg/engine';
import { Store } from '@prg/mcp';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { config, ROOT } from '../src/config.ts';
import { RunManager } from '../src/runner.ts';
import type { TrueForgeClient } from '@prg/trueforge';

const files = readCaseDir(join(ROOT, 'samples', 'hard-1'));

function setup(status: 'completed' | 'running' = 'completed', edit?: (results: Results) => Results) {
  const store = new Store(':memory:');
  const id = randomUUID();
  store.createRun({ id, instruction: 'test', input_name: 'test', run_token: randomUUID(), model: 'test-model' });
  const results = runChecks(loadInputs(files));
  store.saveResults(id, edit ? edit(results) : results);
  store.updateRun(id, { status, trueforge_session_id: 'session-1' });
  return { store, id };
}

describe('RunManager release anyway', () => {
  it('records the named decision and starts a follow-up for only the selected REVIEW lines', async () => {
    const { store, id } = setup();
    let followUpInput = '';
    const tf = {
      streamTurn: vi.fn(async (_sessionId: string, input: string) => {
        followUpInput = input;
        return { status: 'done' };
      }),
    } as unknown as TrueForgeClient;
    const manager = new RunManager(store, tf, { ...config, dataDir: mkdtempSync(join(tmpdir(), 'prg-run-')) });

    manager.releaseReviewed(id, [8], 'Confirmed the separate delivery with the vendor.', 'Asha');
    await vi.waitFor(() => expect(manager.isLive(id)).toBe(false));

    expect(store.activeOverrides(id).get(8)).toMatchObject({
      reason: 'Confirmed the separate delivery with the vendor.',
      by_name: 'Asha',
    });
    expect(followUpInput).toContain('line_nos [8]');
    expect(followUpInput).toContain('Confirmed the separate delivery with the vendor.');
    expect(store.getRun(id)?.status).toBe('completed');
  });

  it('rejects unfinished, stopped, and non-REVIEW runs before recording an override', () => {
    const { store, id } = setup('running');
    const manager = new RunManager(store, {} as TrueForgeClient, config);
    expect(() => manager.releaseReviewed(id, [8], 'Confirmed a separate delivery.', 'Asha')).toThrow(/after the run has completed/);

    store.updateRun(id, { status: 'completed' });
    expect(() => manager.releaseReviewed(id, [1], 'Confirmed a separate delivery.', 'Asha')).toThrow(/Only REVIEW lines/);

    const stopped = setup('completed', (results) => ({
      ...results,
      stop: { code: 'C1', batch_total: 1, control_total: 2, difference: 1, reason: 'Control mismatch', refs: [] },
    }));
    const stoppedManager = new RunManager(stopped.store, {} as TrueForgeClient, config);
    expect(() => stoppedManager.releaseReviewed(stopped.id, [8], 'Confirmed a separate delivery.', 'Asha')).toThrow(/stopped \(C1\)/);
    expect(stopped.store.overrides(stopped.id)).toHaveLength(0);
  });
});
