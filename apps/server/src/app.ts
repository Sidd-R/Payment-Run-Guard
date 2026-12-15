/** REST + SSE API. */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { ValidationError, type Results } from '@prg/engine';
import type { BankEndpoint, Store, RunRow } from '@prg/mcp';
import type { TrueForgeClient } from '@prg/trueforge';
import { ROOT, STANDARD_INSTRUCTION, type Config } from './config.ts';
import type { BusEvent, RunManager } from './runner.ts';
import { auditFileName, buildAuditCsv } from './audit.ts';
import { buildDashboard, flagHistory, type DashboardRun } from './dashboard.ts';
import { vendorRisk, type VendorRisk } from './risk.ts';
import { createRun, expandEmailsZip } from './runs.ts';
import { readCaseDir } from '../../../scripts/caseio.ts';

const SAMPLES = join(ROOT, 'samples');
const FIELD_TO_FILE: Record<string, string> = {
  payment_batch: 'payment_batch.csv',
  batch_control: 'batch_control.json',
  vendor_master: 'vendor_master.csv',
  payment_history: 'payment_history.csv',
};

export interface AppDeps {
  store: Store;
  runner: RunManager;
  tf: TrueForgeClient;
  cfg: Config;
  mcpUrl: string;
  /** The bank's release with every check; without it overridden lines cannot be paid from the app. */
  release?: BankEndpoint['release'];
}

const MIN_REASON = 10;

const publicRun = (r: RunRow, runner: RunManager) => {
  const { run_token: _token, summary_json, ...rest } = r;
  void _token;
  return { ...rest, summary: summary_json ? (JSON.parse(summary_json) as unknown) : null, trueforge_url: r.trueforge_session_id ? runner.sessionUrl(r.trueforge_session_id) : null };
};

function listSamples(): Array<{ name: string; description: string }> {
  if (!existsSync(SAMPLES)) return [];
  return readdirSync(SAMPLES).sort().map((name) => {
    const exp = join(SAMPLES, name, 'expected.json');
    const description = existsSync(exp) ? String((JSON.parse(readFileSync(exp, 'utf8')) as { description?: string }).description ?? '') : '';
    return { name, description };
  });
}

function sampleFiles(name: string): Record<string, string> | null {
  if (!/^[a-z0-9-]+$/.test(name) || !existsSync(join(SAMPLES, name))) return null;
  return readCaseDir(join(SAMPLES, name));
}

export function createApp(d: AppDeps): express.Express {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 60 } });

  const start = (res: Response, files: Record<string, string>, instruction: string, inputName: string): void => {
    try {
      const id = createRun(d.store, d.cfg.dataDir, files, instruction.trim() || STANDARD_INSTRUCTION, inputName, d.cfg.model);
      void d.runner.start(id);
      res.status(201).json({ id });
    } catch (err) {
      if (err instanceof ValidationError) { res.status(422).json({ error: 'Input validation failed', issues: err.issues }); return; }
      throw err;
    }
  };

  app.get('/api/health', async (_req, res) => {
    const trueforge = await d.tf.healthy();
    let mcp = false;
    try { mcp = (await fetch(d.mcpUrl, { method: 'POST' })).status === 401; } catch { mcp = false; }
    res.json({ server: 'ok', trueforge: trueforge ? 'ok' : 'down', trueforge_url: d.cfg.trueforgeUiUrl, mcp: mcp ? 'ok' : 'down', model: d.cfg.model, fallback_models: d.cfg.fallbackModels, bank: d.cfg.bank === 'cashfree' ? 'cashfree-sandbox' : 'mock',
      alerts: Boolean(d.cfg.alerts?.webhookUrl) });
  });

  app.get('/api/samples', (_req, res) => { res.json({ samples: listSamples() }); });
  app.get('/api/samples/:name/files', (req, res) => {
    const files = sampleFiles(req.params.name);
    if (!files) { res.status(404).json({ error: 'unknown sample' }); return; }
    res.json({ files });
  });
  app.post('/api/runs/from-sample/:name', (req, res) => {
    const files = sampleFiles(req.params.name);
    if (!files) { res.status(404).json({ error: 'unknown sample' }); return; }
    start(res, files, String((req.body as { instruction?: string } | undefined)?.instruction ?? ''), `sample: ${req.params.name}`);
  });

  app.post('/api/runs', upload.any(), (req, res) => {
    const files: Record<string, string> = {};
    for (const f of (req.files as Express.Multer.File[] | undefined) ?? []) {
      if (FIELD_TO_FILE[f.fieldname]) files[FIELD_TO_FILE[f.fieldname]!] = f.buffer.toString('utf8');
      else if (f.fieldname === 'emails' && f.originalname.toLowerCase().endsWith('.zip')) Object.assign(files, expandEmailsZip(new Uint8Array(f.buffer)));
      else if (f.fieldname === 'emails' && f.originalname.toLowerCase().endsWith('.txt')) files[`emails/${f.originalname.split(/[\\/]/).pop()}`] = f.buffer.toString('utf8');
    }
    const body = req.body as { instruction?: string; input_name?: string };
    start(res, files, String(body.instruction ?? ''), String(body.input_name || 'upload'));
  });

  app.get('/api/runs', (_req, res) => {
    const runs = d.store.listRuns().map((r) => {
      const results = d.store.latestResults<Results>(r.id);
      return { ...publicRun(r, d.runner), headline: results ? { ...results.headline, stop: results.stop ? { difference: results.stop.difference } : null } : null };
    });
    res.json({ runs });
  });

  const runsWithResults = (): DashboardRun[] => d.store.listRuns().flatMap((r) => {
    const results = d.store.latestResults<Results>(r.id);
    return results ? [{ id: r.id, created_at: r.created_at, results }] : [];
  });

  /** Risk for this run's vendors from other batches dated on or before it. */
  const riskFor = (results: Results): Record<string, VendorRisk> => {
    const risk = vendorRisk(flagHistory(runsWithResults(), d.store.allPayments()), results.payment_date, results.batch_id);
    return Object.fromEntries(results.lines.flatMap((l) => { const v = risk.get(l.vendor_id); return v ? [[l.vendor_id, v]] : []; }));
  };

  app.get('/api/dashboard', (_req, res) => {
    res.json(buildDashboard(runsWithResults(), d.store.allPayments()));
  });

  app.get('/api/bank', (_req, res) => { res.json({ live_payments: d.store.livePaymentCount() }); });
  // JSON body required, so another website cannot trigger this with a plain form post.
  app.post('/api/bank/reset', (req, res) => {
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) { res.status(400).json({ error: 'confirm must be true' }); return; }
    if (d.store.listRuns().some((r) => ['running', 'waiting_approval', 'waiting_input'].includes(r.status))) {
      res.status(409).json({ error: 'A run is still in progress. Finish or cancel it before resetting the mock bank.' });
      return;
    }
    res.json({ cleared: d.store.voidPayments() });
  });

  app.get('/api/runs/:id', (req, res) => {
    const r = d.store.getRun(req.params.id);
    if (!r) { res.status(404).json({ error: 'run not found' }); return; }
    const results = d.store.latestResults<Results>(r.id);
    res.json({
      vendor_risk: results ? riskFor(results) : {},
      run: publicRun(r, d.runner),
      live: d.runner.isLive(r.id),
      files: d.store.files(r.id).map(({ kind, filename, sha256 }) => ({ kind, filename, sha256 })),
      results: d.store.latestResults<Results>(r.id) ?? null,
      notes: d.store.notes(r.id),
      approvals: d.store.approvals(r.id).map(({ id, tool, args_json, status, created_at, decided_at }) => ({ id, tool, args: JSON.parse(args_json) as unknown, status, created_at, decided_at })),
      payments: d.store.payments(r.id),
      overrides: d.store.overrides(r.id),
      verification_requests: d.store.verificationRequests(r.id),
    });
  });

  app.get('/api/runs/:id/audit.csv', (req, res) => {
    const r = d.store.getRun(req.params.id);
    const results = r && d.store.latestResults<Results>(r.id);
    if (!r || !results) { res.status(404).json({ error: r ? 'This run has no check results to export yet.' : 'run not found' }); return; }
    const csv = buildAuditCsv({
      run: r, results, notes: d.store.notes(r.id), payments: d.store.payments(r.id), risk: riskFor(results), overrides: [...d.store.activeOverrides(r.id).values()],
      approvals: d.store.approvals(r.id).map((a) => ({ id: a.id, tool: a.tool, args: JSON.parse(a.args_json) as unknown, status: a.status, decided_at: a.decided_at })),
    });
    res.type('text/csv; charset=utf-8').attachment(auditFileName(results.batch_id, r.id)).send(csv);
  });

  app.get('/api/runs/:id/file', (req, res) => {
    const f = d.store.files(req.params.id).find((x) => x.filename === req.query.name);
    if (!f) { res.status(404).json({ error: 'file not found' }); return; }
    res.type('text/plain; charset=utf-8').send(readFileSync(f.path, 'utf8'));
  });

  app.get('/api/runs/:id/events', (req, res) => {
    const id = req.params.id;
    if (!d.store.getRun(id)) { res.status(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const after = Number(req.headers['last-event-id'] ?? req.query.after ?? 0) || 0;
    let last = after;
    const send = (e: BusEvent): void => {
      if (e.seq <= last) return;
      last = e.seq;
      res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
    };
    const onLive = (e: BusEvent): void => send(e);
    d.runner.bus.on(id, onLive);
    d.store.events(id, after).forEach(send);
    res.write(`event: replayed\ndata: {"seq":${last}}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => { clearInterval(ping); d.runner.bus.off(id, onLive); });
  });

  app.post('/api/runs/:id/approvals/:approvalId', async (req, res) => {
    const { decision, reason } = (req.body ?? {}) as { decision?: string; reason?: string };
    if (decision !== 'approve' && decision !== 'reject') { res.status(400).json({ error: 'decision must be approve or reject' }); return; }
    await d.runner.decide(req.params.id, req.params.approvalId, decision === 'approve', reason ?? '');
    res.json({ ok: true });
  });

  app.post('/api/runs/:id/questions/:callId', async (req, res) => {
    const { answer, thread_id } = (req.body ?? {}) as { answer?: string; thread_id?: string };
    if (!answer?.trim()) { res.status(400).json({ error: 'answer is required' }); return; }
    await d.runner.answer(req.params.id, req.params.callId, answer.trim(), thread_id ?? 'main');
    res.json({ ok: true });
  });

  /**
   * Manual review override: a person clears a REVIEW line with a written reason. Only REVIEW lines (never HOLD or a
   * C1 stop), only once the run has completed. The rule result stays REVIEW; paying is a separate, confirmed step that
   * goes through every bank check. The agent has no tool for this.
   */
  const overridable = (req: Request, res: Response): { run: RunRow; results: Results } | null => {
    const run = d.store.getRun(String(req.params.id));
    if (!run) { res.status(404).json({ error: 'run not found' }); return null; }
    const results = d.store.latestResults<Results>(run.id);
    if (run.status !== 'completed' || d.runner.isLive(run.id) || !results) { res.status(409).json({ error: 'Overrides are only possible after the run has completed.' }); return null; }
    if (results.stop) { res.status(409).json({ error: 'The batch is stopped (C1). Nothing in it can be overridden.' }); return null; }
    return { run, results };
  };

  app.post('/api/runs/:id/overrides', (req, res) => {
    const ok = overridable(req, res);
    if (!ok) return;
    const body = (req.body ?? {}) as { line_no?: unknown; reason?: unknown; by?: unknown };
    const lineNo = Number(body.line_no);
    const reason = String(body.reason ?? '').trim();
    const by = String(body.by ?? '').trim();
    const line = ok.results.lines.find((l) => l.line_no === lineNo);
    if (!line) { res.status(400).json({ error: `Line ${String(body.line_no)} is not in this batch.` }); return; }
    if (line.outcome !== 'REVIEW') { res.status(409).json({ error: `Only REVIEW lines can be overridden. Line ${lineNo} is ${line.outcome}.` }); return; }
    if (reason.length < MIN_REASON) { res.status(400).json({ error: `Write a reason of at least ${MIN_REASON} characters (what you checked and why it is safe).` }); return; }
    if (!by || by.length > 80) { res.status(400).json({ error: 'Your name is required (up to 80 characters).' }); return; }
    if (reason.length > 1000) { res.status(400).json({ error: 'The reason is too long (1000 characters at most).' }); return; }
    if (d.store.payments(ok.run.id).some((p) => p.line_no === lineNo)) { res.status(409).json({ error: `Line ${lineNo} is already paid.` }); return; }
    if (d.store.activeOverrides(ok.run.id).has(lineNo)) { res.status(409).json({ error: `Line ${lineNo} is already overridden.` }); return; }
    const row = d.store.addOverride({ id: `OVR-${randomBytes(4).toString('hex').toUpperCase()}`, run_id: ok.run.id, line_no: lineNo, reason, by_name: by });
    res.status(201).json({ override: row });
  });

  app.delete('/api/runs/:id/overrides/:lineNo', (req, res) => {
    const run = d.store.getRun(req.params.id);
    if (!run) { res.status(404).json({ error: 'run not found' }); return; }
    const lineNo = Number(req.params.lineNo);
    if (d.store.payments(run.id).some((p) => p.line_no === lineNo)) { res.status(409).json({ error: `Line ${lineNo} is already paid, so its override cannot be undone.` }); return; }
    if (!d.store.revokeOverride(run.id, lineNo)) { res.status(404).json({ error: `Line ${lineNo} has no active override.` }); return; }
    res.json({ ok: true });
  });

  // JSON body with confirm: true, so another website cannot trigger a payment with a plain form post.
  app.post('/api/runs/:id/overrides/release', async (req, res) => {
    if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) { res.status(400).json({ error: 'confirm must be true' }); return; }
    const ok = overridable(req, res);
    if (!ok) return;
    if (!d.release) { res.status(503).json({ error: 'The bank is not connected to this server.' }); return; }
    const paid = new Set(d.store.payments(ok.run.id).map((p) => p.line_no));
    const lineNos = [...d.store.activeOverrides(ok.run.id).keys()].filter((n) => !paid.has(n)).sort((a, b) => a - b);
    if (!lineNos.length) { res.status(400).json({ error: 'There are no overridden lines waiting to be paid.' }); return; }
    // The person's confirmation is the approval for exactly these lines; the bank checks and consumes it.
    const approvalId = `manual-${randomBytes(6).toString('hex')}`;
    d.store.addApproval({ id: approvalId, run_id: ok.run.id, turn_id: 'manual', thread_id: 'manual-override', tool_call_id: approvalId, tool: 'release_payment_batch', args_json: JSON.stringify({ line_nos: lineNos }) });
    d.store.decideApproval(approvalId, 'approved');
    const out = await d.release(ok.run, lineNos);
    const message = out.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    // If the bank did not use it (refused, or used an older identical approval), close it so it can never pay later.
    d.store.db.prepare("UPDATE approvals SET status = 'rejected' WHERE id = ? AND status = 'approved'").run(approvalId);
    if (out.isError) {
      res.status(409).json({ error: message });
      return;
    }
    res.json({ line_nos: lineNos, result: JSON.parse(message) as unknown });
  });

  app.post('/api/runs/:id/cancel', async (req, res) => {
    await d.runner.cancel(req.params.id);
    res.json({ ok: true });
  });

  const web = join(ROOT, 'apps', 'web', 'dist');
  if (existsSync(web)) {
    app.use(express.static(web));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(join(web, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
  });
  return app;
}
