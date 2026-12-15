/** REST + SSE API. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { ValidationError, type Results } from '@prg/engine';
import type { Store, RunRow } from '@prg/mcp';
import type { TrueForgeClient } from '@prg/trueforge';
import { ROOT, STANDARD_INSTRUCTION, type Config } from './config.ts';
import type { BusEvent, RunManager } from './runner.ts';
import { buildDashboard } from './dashboard.ts';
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
}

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
    res.json({ server: 'ok', trueforge: trueforge ? 'ok' : 'down', trueforge_url: d.cfg.trueforgeUiUrl, mcp: mcp ? 'ok' : 'down', model: d.cfg.model, fallback_models: d.cfg.fallbackModels, bank: d.cfg.bank === 'cashfree' ? 'cashfree-sandbox' : 'mock' });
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

  app.get('/api/dashboard', (_req, res) => {
    const runs = d.store.listRuns().flatMap((r) => {
      const results = d.store.latestResults<Results>(r.id);
      return results ? [{ id: r.id, created_at: r.created_at, results }] : [];
    });
    res.json(buildDashboard(runs, d.store.allPayments()));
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
    res.json({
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

  app.post('/api/runs/:id/release-reviewed', (req, res) => {
    const { line_nos, reason } = (req.body ?? {}) as { line_nos?: unknown; reason?: unknown };
    if (!Array.isArray(line_nos) || !line_nos.every((n) => Number.isInteger(n))) { res.status(400).json({ error: 'line_nos must be a list of line numbers' }); return; }
    if (typeof reason !== 'string') { res.status(400).json({ error: 'reason is required' }); return; }
    d.runner.releaseReviewed(req.params.id, line_nos as number[], reason);
    res.status(202).json({ ok: true });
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
