import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { loadInputs, runChecks } from '@prg/engine';
import { readCaseDir } from '../../../scripts/caseio.ts';
import { bankEndpoint, RunContext, Store } from '../src/index.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'prg-practice-'));
const files = readCaseDir(join(ROOT, 'samples', 'hard-1'));

function world() {
  const store = new Store(':memory:');
  const bank = bankEndpoint(new RunContext(store));
  /** A hard-1 run, checked against the payments it can see. Line 2 is clean. */
  const run = (practice: boolean) => {
    const id = randomUUID();
    store.createRun({ id, instruction: 't', input_name: practice ? 'sample: hard-1' : 'upload', run_token: randomUUID(), model: null, practice });
    for (const [name, content] of Object.entries(files)) {
      const path = join(tmp, id, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      store.addFile(id, name, name, createHash('sha256').update(content).digest('hex'), path);
    }
    const results = runChecks(loadInputs(files), store.priorPayments(id));
    store.saveResults(id, results);
    const line2 = results.lines.find((l) => l.line_no === 2)!;
    const pay = async () => {
      const approval = randomUUID();
      store.addApproval({ id: approval, run_id: id, turn_id: 't', thread_id: 'main', tool_call_id: approval, tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: [2] }) });
      store.decideApproval(approval, 'approved');
      const r = await bank.release(store.getRun(id)!, [2]);
      return { error: Boolean(r.isError), text: r.content.map((c) => (c.type === 'text' ? c.text : '')).join('') };
    };
    return { id, line2, pay };
  };
  return { store, run };
}

describe('practice runs', () => {
  it('can pay the same sample invoice as often as you like, without blocking a real batch', async () => {
    const { store, run } = world();
    for (let i = 0; i < 2; i++) {
      const p = run(true);
      expect(p.line2).toMatchObject({ outcome: 'RELEASE', codes: [] });
      expect((await p.pay()).error).toBe(false);
    }
    expect(store.livePaymentCount()).toBe(0);

    const real = run(false);
    expect(real.line2.outcome).toBe('RELEASE'); // practice payments are not history
    expect((await real.pay()).error).toBe(false);
    expect(store.livePaymentCount()).toBe(1);
  });

  it('still blocks a real repeat, and a real payment never blocks a practice run', async () => {
    const { run } = world();
    const first = run(false);
    expect((await first.pay()).error).toBe(false);

    const again = run(false);
    expect(again.line2).toMatchObject({ outcome: 'HOLD', codes: ['R10'] });
    expect((await again.pay()).text).toMatch(/only RELEASE lines/);

    const practice = run(true);
    expect(practice.line2.outcome).toBe('RELEASE');
    expect((await practice.pay()).error).toBe(false);
  });

  it('turns the sample runs of an older database into practice runs', () => {
    const file = join(tmp, 'before-practice.sqlite');
    const old = new Database(file);
    old.exec(`CREATE TABLE runs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, instruction TEXT NOT NULL, input_name TEXT NOT NULL,
        run_token TEXT NOT NULL UNIQUE, trueforge_session_id TEXT, turn_id TEXT, model TEXT, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, summary_json TEXT, error TEXT);
      CREATE TABLE mock_payments (receipt_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, batch_id TEXT NOT NULL, line_no INTEGER NOT NULL, vendor_id TEXT NOT NULL,
        amount_paise INTEGER NOT NULL, bank_account TEXT NOT NULL, ifsc TEXT NOT NULL, approval_id TEXT NOT NULL, created_at TEXT NOT NULL,
        invoice_no TEXT, invoice_key TEXT, voided_at TEXT, UNIQUE (run_id, line_no));
      CREATE UNIQUE INDEX mock_payments_once ON mock_payments (vendor_id, invoice_key) WHERE voided_at IS NULL;`);
    old.prepare("INSERT INTO runs (id, created_at, status, instruction, input_name, run_token) VALUES ('s1', 'x', 'completed', 't', 'sample: hard-1', 'k1'), ('u1', 'x', 'completed', 't', 'upload', 'k2')").run();
    old.prepare("INSERT INTO mock_payments VALUES ('PAY-1', 's1', 'B', 2, 'V1', 100, '1', 'I', 'a', '2026-12-01T00:00:00.000Z', 'INV-1', 'INV1', NULL)").run();
    old.close();

    const store = new Store(file);
    expect([store.getRun('s1')?.practice, store.getRun('u1')?.practice]).toEqual([1, 0]);
    expect(store.livePaymentCount()).toBe(0);
    expect(store.priorPayments('u1')).toEqual([]);
    // The old index is gone: a real payment of the same invoice is allowed once, and only once.
    const real = { batch_id: 'B', line_no: 2, vendor_id: 'V1', invoice_no: 'INV-1', amount_paise: 100, bank_account: '1', ifsc: 'I', approval_id: 'a' };
    store.addPayment({ ...real, receipt_id: 'PAY-2', run_id: 'u1' });
    expect(() => store.addPayment({ ...real, receipt_id: 'PAY-3', run_id: 'u2' })).toThrow(/UNIQUE/);
    store.db.close();
  });
});
