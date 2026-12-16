/** REST + SSE API. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { DEFAULT_SETTINGS, OPTIONAL_RULES, parseSettings, RULE_LABELS, SETTING_FIELDS, settingsChanges, ValidationError, type Results, type RuleSettings } from '@prg/engine';
import type { BankFileRow, Store, RunRow } from '@prg/mcp';
import type { TrueForgeClient } from '@prg/trueforge';
import { ROOT, STANDARD_INSTRUCTION, type Config } from './config.ts';
import type { BusEvent, RunManager } from './runner.ts';
import { auditFileName, buildAuditCsv } from './audit.ts';
import { buildDashboard, flagHistory, type DashboardRun } from './dashboard.ts';
import { vendorRisk, type VendorRisk } from './risk.ts';
import { createRun, expandEmailsZip } from './runs.ts';
import { buildBankFile, parsePayingAccount, payingAccount } from './bankfile.ts';
import { HttpError } from './errors.ts';
import { guardRequests, isUserFacing, limitRate } from './security.ts';
import { applyFixes, controlText, rerunOutcome, type FixRequest, type RerunRecord } from './rerun.ts';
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

const MIN_REASON = 10;

/** A typed name for the audit trail (the app has no sign-in). */
function nameOf(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > 80) throw new HttpError(400, 'Your name is required (up to 80 characters).');
  return s;
}

function reasonOf(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < MIN_REASON || s.length > 1000) throw new HttpError(400, `Give a reason of ${MIN_REASON} to 1000 characters; it is kept in the change log.`);
  return s;
}

/** A bank file without its content (the content is only sent as the download). */
const bankFileMeta = (f: BankFileRow): Omit<BankFileRow, 'content'> => ({
  run_id: f.run_id, file_name: f.file_name, sha256: f.sha256, line_count: f.line_count, total_paise: f.total_paise, by_name: f.by_name, created_at: f.created_at,
});

/** The rule settings new runs check with. */
export function currentRules(store: Store): RuleSettings {
  return parseSettings(store.getSetting('rules') ?? DEFAULT_SETTINGS).settings;
}

const publicRun = (r: RunRow, runner: RunManager) => {
  const { run_token: _token, summary_json, ...rest } = r;
  void _token;
  return { ...rest, summary: summary_json ? (JSON.parse(summary_json) as unknown) : null, trueforge_url: r.trueforge_session_id ? runner.sessionUrl(r.trueforge_session_id) : null };
};

function listSamples(): Array<{ name: string; description: string }> {
  if (!existsSync(SAMPLES)) return [];
  return readdirSync(SAMPLES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().map((name) => {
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
  app.disable('x-powered-by');
  const publicHost = (() => { try { return d.cfg.alerts?.publicUrl ? [new URL(d.cfg.alerts.publicUrl).hostname] : []; } catch { return []; } })();
  app.use(guardRequests(publicHost));
  app.use(express.json({ limit: '2mb' }));
  // Starting a run, a re-run or a follow-up turn spends model credits.
  const startLimit = limitRate(10, 60_000);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 60 } });

  const start = (res: Response, files: Record<string, string>, instruction: string, inputName: string, practice: boolean): void => {
    try {
      const id = createRun(d.store, d.cfg.dataDir, files, instruction.trim() || STANDARD_INSTRUCTION, inputName, d.cfg.model, practice, { settings: currentRules(d.store) });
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
  app.post('/api/runs/from-sample/:name', startLimit, (req, res) => {
    const files = sampleFiles(req.params.name);
    if (!files) { res.status(404).json({ error: 'unknown sample' }); return; }
    start(res, files, String((req.body as { instruction?: string } | undefined)?.instruction ?? ''), `sample: ${req.params.name}`, true);
  });

  app.post('/api/runs', startLimit, upload.any(), (req, res) => {
    const files: Record<string, string> = {};
    for (const f of (req.files as Express.Multer.File[] | undefined) ?? []) {
      if (FIELD_TO_FILE[f.fieldname]) files[FIELD_TO_FILE[f.fieldname]!] = f.buffer.toString('utf8');
      else if (f.fieldname === 'emails' && f.originalname.toLowerCase().endsWith('.zip')) Object.assign(files, expandEmailsZip(new Uint8Array(f.buffer)));
      else if (f.fieldname === 'emails' && f.originalname.toLowerCase().endsWith('.txt')) files[`emails/${f.originalname.split(/[\\/]/).pop()}`] = f.buffer.toString('utf8');
    }
    const body = req.body as { instruction?: string; input_name?: string; practice?: string };
    start(res, files, String(body.instruction ?? ''), String(body.input_name || 'upload'), body.practice === 'true' || String(body.input_name ?? '').startsWith('sample:'));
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
    return results ? [{ id: r.id, created_at: r.created_at, results, practice: Boolean(r.practice) }] : [];
  });

  /** Risk for this run's vendors from other batches dated on or before it. */
  const riskFor = (results: Results): Record<string, VendorRisk> => {
    const risk = vendorRisk(flagHistory(runsWithResults(), d.store.allPayments()), results.payment_date, results.batch_id);
    return Object.fromEntries(results.lines.flatMap((l) => { const v = risk.get(l.vendor_id); return v ? [[l.vendor_id, v]] : []; }));
  };

  app.get('/api/dashboard', (_req, res) => {
    res.json(buildDashboard(runsWithResults(), d.store.allPayments()));
  });


  app.get('/api/runs/:id', (req, res) => {
    const r = d.store.getRun(req.params.id);
    if (!r) { res.status(404).json({ error: 'run not found' }); return; }
    const results = d.store.latestResults<Results>(r.id);
    const rerun = r.rerun_json ? JSON.parse(r.rerun_json) as RerunRecord : null;
    const parent = r.parent_run_id ? d.store.latestResults<Results>(r.parent_run_id) : undefined;
    const bankFile = d.store.bankFile(r.id);
    res.json({
      rerun: rerun && { ...rerun, from_batch_id: parent?.batch_id ?? null, outcome: parent ? rerunOutcome(parent, results ?? null, rerun) : null },
      child_run_id: d.store.childRun(r.id)?.id ?? null,
      bank_file: bankFile ? bankFileMeta(bankFile) : null,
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
    const rerun = r.rerun_json ? JSON.parse(r.rerun_json) as RerunRecord : null;
    const csv = buildAuditCsv({
      fixes: rerun?.fixes.map((f) => ({ line_no: f.line_no, text: f.text, by_name: rerun.by_name })), bank_file: d.store.bankFile(r.id),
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

  // ---- Fix and re-run: corrected copies of the files run again as a new run linked to this one ----
  app.post('/api/runs/:id/rerun', startLimit, (req, res) => {
    const run = d.store.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run not found');
    if (d.runner.isLive(run.id) || !['completed', 'failed', 'cancelled'].includes(run.status)) throw new HttpError(409, 'Wait for the run to finish before fixing and re-running it.');
    const child = d.store.childRun(run.id);
    if (child) throw new HttpError(409, 'This run was already fixed and re-run. Continue from the new run.');
    const results = d.store.latestResults<Results>(run.id);
    if (!results) throw new HttpError(409, 'This run has no check results to fix.');
    const body = (req.body ?? {}) as { fixes?: FixRequest[]; by?: unknown };
    const by = nameOf(body.by);
    const files = Object.fromEntries(d.store.files(run.id).map((f) => [f.filename, readFileSync(f.path, 'utf8')]));
    const { files: fixed, record } = applyFixes(run.id, files, results, d.store.payments(run.id).map((p) => p.line_no), body.fixes ?? [], by);
    const inputName = run.input_name.replace(/ · fixed( \d+)?$/, '');
    const round = (run.input_name.match(/ · fixed (\d+)$/)?.[1] ?? (run.input_name.endsWith(' · fixed') ? '1' : '0'));
    const id = createRun(d.store, d.cfg.dataDir, fixed, run.instruction, `${inputName} · fixed${Number(round) ? ` ${Number(round) + 1}` : ''}`, d.cfg.model, Boolean(run.practice),
      { settings: currentRules(d.store), parent_run_id: run.id, rerun: record });
    d.runner.record(run.id, 'prg.rerun', { child_run_id: id, by_name: by, fixes: record.fixes.map((f) => `line ${f.line_no}: ${f.text}`), control_total: controlText(record.control_total) });
    void d.runner.start(id);
    res.status(201).json({ id });
  });

  // ---- Bank file: generated once from the released lines; the run is then locked ----
  app.post('/api/runs/:id/bank-file', (req, res) => {
    const run = d.store.getRun(req.params.id);
    if (!run) throw new HttpError(404, 'run not found');
    const existing = d.store.bankFile(run.id);
    if (existing) { res.json({ bank_file: bankFileMeta(existing) }); return; }
    if (d.runner.isLive(run.id) || run.status !== 'completed') throw new HttpError(409, 'The bank file can be generated once the run has completed.');
    const by = nameOf((req.body as { by?: unknown } | undefined)?.by);
    const results = d.store.latestResults<Results>(run.id);
    const paid = d.store.paymentDetails(run.id);
    if (!results || !paid.length) throw new HttpError(409, 'Nothing was released in this run, so there is no bank file.');
    if (paid.some((p) => p.rail !== 'mock')) throw new HttpError(409, 'These payments went out through the Cashfree sandbox already; there is no file to upload.');
    const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
    const file = buildBankFile({
      batch_id: results.batch_id, payment_date: results.payment_date, practice: Boolean(run.practice), account: payingAccount(d.store),
      lines: paid.map((p) => ({ line_no: p.line_no, vendor_name: byNo.get(p.line_no)?.vendor_name || p.vendor_id, account: p.bank_account, ifsc: p.ifsc, amount_paise: p.amount_paise, receipt_id: p.receipt_id, invoice_no: p.invoice_no ?? '' })),
    });
    d.store.addBankFile({ run_id: run.id, ...file, by_name: by });
    d.runner.record(run.id, 'prg.bank_file', { file_name: file.file_name, sha256: file.sha256, line_count: file.line_count, total_paise: file.total_paise, by_name: by });
    res.status(201).json({ bank_file: bankFileMeta(d.store.bankFile(run.id)!) });
  });
  app.get('/api/runs/:id/bank-file', (req, res) => {
    const f = d.store.bankFile(req.params.id);
    if (!f) throw new HttpError(404, 'No bank file has been generated for this run.');
    res.type('text/csv; charset=utf-8').attachment(f.file_name).send(f.content);
  });

  // ---- Settings: rule thresholds and the paying account; every change needs a name and a reason ----
  const settingsView = () => ({
    rules: currentRules(d.store), defaults: DEFAULT_SETTINGS, fields: SETTING_FIELDS, optional: OPTIONAL_RULES, labels: RULE_LABELS,
    paying_account: payingAccount(d.store),
    log: d.store.settingsLog().map((l) => ({ seq: l.seq, key: l.key, created_at: l.created_at, by_name: l.by_name, reason: l.reason, changes: JSON.parse(l.changes_json) as string[] })),
  });
  app.get('/api/settings', (_req, res) => { res.json(settingsView()); });
  app.put('/api/settings/rules', (req, res) => {
    const body = (req.body ?? {}) as { rules?: unknown; reason?: unknown; by?: unknown };
    const { settings, problems } = parseSettings(body.rules);
    if (problems.length) throw new HttpError(400, problems.join(' '));
    const changes = settingsChanges(currentRules(d.store), settings);
    if (!changes.length) throw new HttpError(400, 'Nothing changed.');
    d.store.setSetting('rules', settings, { by_name: nameOf(body.by), reason: reasonOf(body.reason), changes });
    res.json(settingsView());
  });
  app.put('/api/settings/paying-account', (req, res) => {
    const body = (req.body ?? {}) as { account?: unknown; reason?: unknown; by?: unknown };
    const next = parsePayingAccount(body.account);
    const was = payingAccount(d.store);
    const mask = (a: string): string => `••••${a.slice(-4)}`;
    const changes = [
      ...(was.name !== next.name ? [`Account name: ${was.name} → ${next.name}`] : []),
      ...(was.account !== next.account ? [`Account number: ${mask(was.account)} → ${mask(next.account)}`] : []),
      ...(was.ifsc !== next.ifsc ? [`IFSC: ${was.ifsc} → ${next.ifsc}`] : []),
    ];
    if (!changes.length) throw new HttpError(400, 'Nothing changed.');
    d.store.setSetting('paying_account', next, { by_name: nameOf(body.by), reason: reasonOf(body.reason), changes });
    res.json(settingsView());
  });

  app.post('/api/runs/:id/release-reviewed', startLimit, (req, res) => {
    const { line_nos, reason, by } = (req.body ?? {}) as { line_nos?: unknown; reason?: unknown; by?: unknown };
    if (!Array.isArray(line_nos) || !line_nos.every((n) => Number.isSafeInteger(n))) { res.status(400).json({ error: 'line_nos must be a list of line numbers' }); return; }
    if (typeof reason !== 'string' || reason.trim().length < MIN_REASON) { res.status(400).json({ error: `Write a reason of at least ${MIN_REASON} characters.` }); return; }
    if (reason.trim().length > 1000) { res.status(400).json({ error: 'The reason is too long (1000 characters at most).' }); return; }
    if (typeof by !== 'string' || !by.trim() || by.trim().length > 80) { res.status(400).json({ error: 'Your name is required (up to 80 characters).' }); return; }
    d.runner.releaseReviewed(req.params.id, line_nos as number[], reason.trim(), by.trim());
    res.status(202).json({ ok: true });
  });

  app.delete('/api/runs/:id/overrides/:lineNo', (req, res) => {
    const run = d.store.getRun(req.params.id);
    if (!run) { res.status(404).json({ error: 'run not found' }); return; }
    if (run.status !== 'completed' || d.runner.isLive(run.id)) { res.status(409).json({ error: 'Overrides can only be undone after the run has completed.' }); return; }
    const lineNo = Number(req.params.lineNo);
    if (!Number.isSafeInteger(lineNo)) { res.status(400).json({ error: 'lineNo must be a line number.' }); return; }
    if (d.store.bankFile(run.id)) { res.status(409).json({ error: 'The bank file for this run has been generated, so the run is locked.' }); return; }
    if (d.store.payments(run.id).some((p) => p.line_no === lineNo)) { res.status(409).json({ error: `Line ${lineNo} is already paid, so its override cannot be undone.` }); return; }
    if (!d.store.revokeOverride(run.id, lineNo)) { res.status(404).json({ error: `Line ${lineNo} has no active override.` }); return; }
    res.json({ ok: true });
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

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (err instanceof HttpError) { res.status(err.status).json({ error: err.message }); return; }
    const e = err as { name?: string; type?: string; message?: string };
    if (e.name === 'MulterError') { res.status(400).json({ error: `Upload refused: ${e.message ?? 'invalid upload'}.` }); return; }
    if (e.type === 'entity.parse.failed') { res.status(400).json({ error: 'The request body is not valid JSON.' }); return; }
    if (e.type === 'entity.too.large') { res.status(413).json({ error: 'The request body is too large.' }); return; }
    if (isUserFacing(err)) { res.status(409).json({ error: err.message }); return; }
    console.error(`${req.method} ${req.path} failed:`, err);
    res.status(500).json({ error: 'Something went wrong on the server. The details are in the server log.' });
  });
  return app;
}
