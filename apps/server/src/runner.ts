/**
 * Drives one run through TrueForge: session per attempt, streamed turn,
 * every event persisted to run_events (so runs replay after a restart),
 * approvals and ask-user pauses surfaced to the UI and answered back to
 * TrueForge. The agent loop itself lives in TrueForge.
 */
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Results } from '@prg/engine';
import type { RunStatus, Store } from '@prg/mcp';
import { AttemptFailed, MessageBuffer, TrueForgeClient, withFallback, type WireEvent } from '@prg/trueforge';
import { costUsd, priceFor, type Config } from './config.ts';
import { renderAgentSpec } from './setup.ts';

export interface BusEvent {
  seq: number;
  ts: string;
  type: string;
  payload: unknown;
}

interface Live {
  abort: AbortController;
  sessionId: string;
  turnId: string;
  headers: Record<string, string>;
  cancelled: boolean;
  usageBase: { input: number; cached: number; output: number };
  /** Model of the current attempt and the cost already spent by failed attempts, so a fallback is priced at its own rates. */
  model: string;
  costBase: number;
}

export interface RunnerOptions {
  /** Test-only (npm run eval:agent): approve every approval and answer questions with the first option. Never set by the HTTP server. */
  autoApprove?: boolean;
  /** Called after every status change (alerts). Must not throw. */
  onStatus?: (runId: string, status: RunStatus) => void;
}

export class RunManager {
  readonly bus = new EventEmitter();
  private live = new Map<string, Live>();

  constructor(private store: Store, private tf: TrueForgeClient, private cfg: Config, private opts: RunnerOptions = {}) {
    this.bus.setMaxListeners(100);
  }

  sessionUrl(sessionId: string): string {
    return `${this.cfg.trueforgeUiUrl}/sessions/${sessionId}`;
  }

  /** Persist and broadcast one event. */
  record(runId: string, type: string, payload: unknown): void {
    const seq = this.store.addEvent(runId, type, payload);
    this.bus.emit(runId, { seq, ts: new Date().toISOString(), type, payload } satisfies BusEvent);
  }

  private setStatus(runId: string, status: RunStatus, extra: Partial<Parameters<Store['updateRun']>[1]> = {}): void {
    const done = status === 'completed' || status === 'failed' || status === 'cancelled';
    this.store.updateRun(runId, { status, ...(done ? { finished_at: new Date().toISOString() } : {}), ...extra });
    this.record(runId, 'prg.status', { status, ...extra });
    try { this.opts.onStatus?.(runId, status); } catch { /* alerts never affect a run */ }
  }

  isLive(runId: string): boolean {
    return this.live.has(runId);
  }

  /** Start in the background; resolves when the run ends (used by the CLI / eval). */
  start(runId: string): Promise<void> {
    return this.execute(runId).catch((err: unknown) => {
      this.setStatus(runId, 'failed', { error: err instanceof Error ? err.message : String(err) });
    });
  }

  private async execute(runId: string): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`run ${runId} not found`);
    const live: Live = { abort: new AbortController(), sessionId: '', turnId: '', cancelled: false, usageBase: { input: 0, cached: 0, output: 0 }, model: this.cfg.model, costBase: 0,
      headers: { 'x-tfg-mcp-headers': JSON.stringify({ 'ap-mcp': { 'X-Run-Token': run.run_token }, 'bank-mock': { 'X-Run-Token': run.run_token } }) } };
    this.live.set(runId, live);
    const input = `User's instruction: ${run.instruction}\n\n(Run ${runId}: the input files are already uploaded. Start with load_inputs.)`;
    try {
      const { value } = await withFallback([this.cfg.model, ...this.cfg.fallbackModels], async (model) => {
        const buffer = new MessageBuffer();
        // Primary model: session bound to the registry agent (listed under it in TrueForge).
        // Fallback: a fresh session with the same spec inline and the fallback model.
        const sessionId = model === this.cfg.model
          ? await this.tf.createSession({ name: this.cfg.agentName }, { prg_run_id: runId })
          : await this.tf.createSession({ spec: renderAgentSpec(model).spec }, { prg_run_id: runId });
        live.sessionId = sessionId;
        live.model = model;
        this.store.updateRun(runId, { trueforge_session_id: sessionId, model });
        this.record(runId, 'prg.session', { session_id: sessionId, model, url: this.sessionUrl(sessionId) });
        const terminal = await this.tf.streamTurn(sessionId, input, (e, turnId) => this.onEvent(runId, live, buffer, e, turnId), { signal: live.abort.signal, headers: live.headers });
        if (terminal.status === 'error') throw new AttemptFailed(terminal.message ?? 'turn failed', /\((\d{3})\)/.exec(terminal.message ?? '')?.[1] ? Number(/\((\d{3})\)/.exec(terminal.message ?? '')?.[1]) : undefined);
        return terminal;
      }, {
        shouldStop: () => live.cancelled,
        onFailure: (f) => {
          this.record(runId, 'prg.attempt_failed', f);
          const r = this.store.getRun(runId);
          if (r) { live.usageBase = { input: r.input_tokens, cached: r.cache_read_tokens, output: r.output_tokens }; live.costBase = r.cost_usd; }
        },
      });
      if (live.cancelled || value.status === 'cancelled') { this.setStatus(runId, 'cancelled'); return; }
      this.finishSummary(runId);
      this.setStatus(runId, 'completed');
    } catch (err) {
      if (live.cancelled) { this.setStatus(runId, 'cancelled'); return; }
      throw err;
    } finally {
      this.live.delete(runId);
    }
  }

  /** If the agent never got a summary through validate_draft, keep its last message, marked unvalidated. */
  private finishSummary(runId: string): void {
    const run = this.store.getRun(runId);
    if (run?.summary_json) return;
    const last = [...this.store.events(runId)].reverse().find((e) => e.type === 'turn.done');
    const text = (last?.payload as { state?: { output?: { content?: unknown } } } | undefined)?.state?.output?.content;
    if (typeof text === 'string' && text.trim()) this.store.updateRun(runId, { summary_json: JSON.stringify({ text, validated: false }) });
  }

  private async onEvent(runId: string, live: Live, buffer: MessageBuffer, e: WireEvent, turnId: string): Promise<void> {
    live.turnId = turnId || live.turnId;
    this.store.updateRun(runId, { turn_id: live.turnId });
    buffer.feed(e);
    this.record(runId, e.type, e);

    const metrics = (e.state as { metrics?: Record<string, number> } | undefined)?.metrics;
    if ((e.type === 'turn.update' || e.type === 'turn.done') && metrics) {
      const t = {
        input: live.usageBase.input + (metrics.total_input_tokens ?? 0),
        cached: live.usageBase.cached + (metrics.total_cache_read_tokens ?? 0),
        output: live.usageBase.output + (metrics.total_output_tokens ?? 0),
      };
      const cost = live.costBase + costUsd({ input: metrics.total_input_tokens ?? 0, cached: metrics.total_cache_read_tokens ?? 0, output: metrics.total_output_tokens ?? 0 }, priceFor(live.model));
      this.store.updateRun(runId, { input_tokens: t.input, cache_read_tokens: t.cached, output_tokens: t.output, cost_usd: cost });
      this.record(runId, 'prg.usage', { ...t, cost_usd: cost });
    }

    if (e.type === 'tool.response') {
      const call = buffer.findCall(String(e.tool_call_id ?? ''));
      if (call?.name === 'run_checks') {
        const results = this.store.latestResults<Results>(runId);
        if (results) this.record(runId, 'prg.results', results);
      }
      if (call?.name === 'save_investigator_note') this.record(runId, 'prg.notes', this.store.notes(runId));
      if (call?.name === 'release_payment_batch' || call?.name === 'send_vendor_verification_request') {
        this.record(runId, 'prg.receipts', { payments: this.store.payments(runId), verification_requests: this.store.verificationRequests(runId) });
      }
    }

    if (e.type === 'tool.approval_required' || e.type === 'tool.response_required') {
      for (const ref of e.tool_calls ?? []) {
        const call = buffer.findCall(ref.id) ?? (await this.fetchCall(live.sessionId, live.turnId, ref.id));
        const threadId = e.thread_id ?? 'main';
        if (e.type === 'tool.approval_required') {
          const approvalId = `${runId.slice(0, 8)}-${ref.id}`;
          this.store.addApproval({ id: approvalId, run_id: runId, turn_id: live.turnId, thread_id: threadId, tool_call_id: ref.id, tool: call?.name ?? 'unknown', args_json: JSON.stringify(call?.args ?? {}) });
          this.record(runId, 'prg.approval', { approval_id: approvalId, tool: call?.name ?? 'unknown', args: call?.args ?? {}, thread_id: threadId });
          this.setStatus(runId, 'waiting_approval');
          if (this.opts.autoApprove) await this.decide(runId, approvalId, true, 'auto-approved (test mode)');
        } else {
          const args = (call?.args ?? {}) as { question?: string; options?: unknown[] };
          this.record(runId, 'prg.question', { call_id: ref.id, thread_id: threadId, question: args.question ?? '', options: args.options ?? [] });
          this.setStatus(runId, 'waiting_input');
          if (this.opts.autoApprove) await this.answer(runId, ref.id, String((args.options ?? [])[0] ?? 'ok'), threadId);
        }
      }
    }
    if (e.type === 'turn.update' && e.state?.status === 'running') {
      const run = this.store.getRun(runId);
      if (run && (run.status === 'waiting_approval' || run.status === 'waiting_input')) this.setStatus(runId, 'running');
    }
  }

  /** Fallback when the call was not assembled from the stream: read the turn's stored events. */
  private async fetchCall(sessionId: string, turnId: string, toolCallId: string): Promise<{ name: string; args: Record<string, unknown> } | undefined> {
    const buffer = new MessageBuffer();
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const res = await this.tf.request('GET', `/api/v1/sessions/${sessionId}/turns/${turnId}/events?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      const body = (await res.json()) as { data: Array<{ event?: WireEvent } & WireEvent>; pagination?: { next_cursor?: string | null } };
      body.data.forEach((x) => buffer.feed(x.event ?? x));
      const found = buffer.findCall(toolCallId);
      if (found) return found;
      cursor = body.pagination?.next_cursor ?? '';
      if (!cursor) break;
    }
    return undefined;
  }

  async decide(runId: string, approvalId: string, approve: boolean, reason = ''): Promise<void> {
    const a = this.store.getApproval(approvalId);
    if (!a || a.run_id !== runId) throw new Error('approval not found');
    if (!this.store.decideApproval(approvalId, approve ? 'approved' : 'rejected')) throw new Error(`approval already ${a.status}`);
    const live = this.live.get(runId);
    const run = this.store.getRun(runId);
    this.record(runId, 'prg.approval_decided', { approval_id: approvalId, decision: approve ? 'approved' : 'rejected', reason });
    if (!live || !run?.trueforge_session_id) throw new Error('run is no longer live');
    await this.tf.answerApproval(run.trueforge_session_id, a.turn_id, a.thread_id, a.tool_call_id, approve, reason || 'Rejected by the reviewer.', live.headers);
  }

  /**
   * "Release anyway" for REVIEW lines the reviewer disagrees with. Records the human override
   * (the only thing that lets the bank pay a REVIEW line), then asks the agent, in a follow-up
   * turn of the same TrueForge session, to call release_payment_batch, which pauses for approval
   * as usual. HOLD and STOP lines can never be released this way.
   */
  releaseReviewed(runId: string, lineNos: number[], reason: string, byName: string): void {
    const run = this.store.getRun(runId);
    if (!run) throw new Error('run not found');
    if (run.status !== 'completed') throw new Error('Release anyway is only available after the run has completed.');
    if (this.live.has(runId)) throw new Error('The run is still in progress. Wait for it to finish, then release reviewed lines.');
    if (!run.trueforge_session_id) throw new Error('This run has no TrueForge session to continue.');
    const results = this.store.latestResults<Results>(runId);
    if (!results) throw new Error('This run has no check results.');
    if (results.stop) throw new Error('The run is stopped (C1); nothing can be released.');
    const file = this.store.bankFile(runId);
    if (file) throw new Error(`The bank file ${file.file_name} was generated for this run, so the run is locked. Fix and re-run to pay more lines.`);
    if (!lineNos.length || new Set(lineNos).size !== lineNos.length) throw new Error('Give each line number once.');
    if (reason.trim().length < 10 || reason.trim().length > 1000) throw new Error('Give a reason between 10 and 1000 characters; it is kept in the audit trail.');
    if (!byName.trim() || byName.trim().length > 80) throw new Error('Your name is required (up to 80 characters).');
    const byNo = new Map(results.lines.map((l) => [l.line_no, l]));
    const notReview = lineNos.filter((n) => byNo.get(n)?.outcome !== 'REVIEW');
    if (notReview.length) throw new Error(`Only REVIEW lines can be released anyway. Not REVIEW: ${notReview.map((n) => `line ${n} (${byNo.get(n)?.outcome ?? 'not in batch'})`).join(', ')}. Held lines are cleared by fixing the source data and running again.`);
    const paid = new Set(this.store.payments(runId).map((p) => p.line_no));
    const again = lineNos.filter((n) => paid.has(n));
    if (again.length) throw new Error(`Already paid: line ${again.join(', ')}.`);
    const alreadyOverridden = lineNos.filter((n) => this.store.activeOverrides(runId).has(n));
    if (alreadyOverridden.length) throw new Error(`Already overridden: line ${alreadyOverridden.join(', ')}.`);

    this.store.db.transaction(() => lineNos.forEach((lineNo) => this.store.addOverride({
      id: randomUUID(), run_id: runId, line_no: lineNo, reason: reason.trim(), by_name: byName.trim(),
    })))();
    this.record(runId, 'prg.override', { line_nos: lineNos, reason: reason.trim(), by_name: byName.trim() });
    const list = lineNos.join(', ');
    const input = `The reviewer has read your summary and chose to release REVIEW line${lineNos.length === 1 ? '' : 's'} ${list} anyway. Their reason: "${reason.trim()}". `
      + `The override by ${byName.trim()} is recorded in the app, so the bank will now accept ${lineNos.length === 1 ? 'this line' : 'these lines'}. `
      + `Call release_payment_batch with exactly line_nos [${list}] and nothing else (it will pause for the reviewer's approval). Do not run any other tool and do not call validate_draft. `
      + 'After the result, reply in one or two sentences saying which lines were paid or not paid.';
    void this.followUp(runId, run, input).catch((err: unknown) => {
      this.setStatus(runId, 'completed', { error: `Release anyway failed: ${err instanceof Error ? err.message : String(err)}` });
    });
  }

  private async followUp(runId: string, run: NonNullable<ReturnType<Store['getRun']>>, input: string): Promise<void> {
    const live: Live = { abort: new AbortController(), sessionId: run.trueforge_session_id!, turnId: '', cancelled: false,
      usageBase: { input: run.input_tokens, cached: run.cache_read_tokens, output: run.output_tokens }, model: run.model ?? this.cfg.model, costBase: run.cost_usd,
      headers: { 'x-tfg-mcp-headers': JSON.stringify({ 'ap-mcp': { 'X-Run-Token': run.run_token }, 'bank-mock': { 'X-Run-Token': run.run_token } }) } };
    this.live.set(runId, live);
    try {
      this.setStatus(runId, 'running', { error: null });
      const buffer = new MessageBuffer();
      const terminal = await this.tf.streamTurn(live.sessionId, input, (e, turnId) => this.onEvent(runId, live, buffer, e, turnId), { signal: live.abort.signal, headers: live.headers });
      if (!live.cancelled && terminal.status === 'error') throw new Error(terminal.message ?? 'turn failed');
      this.setStatus(runId, 'completed');
    } catch (err) {
      if (live.cancelled) { this.setStatus(runId, 'completed'); return; }
      throw err;
    } finally {
      this.live.delete(runId);
    }
  }

  async answer(runId: string, callId: string, text: string, threadId = 'main'): Promise<void> {
    const live = this.live.get(runId);
    const run = this.store.getRun(runId);
    if (!live || !run?.trueforge_session_id) throw new Error('run is no longer live');
    this.record(runId, 'prg.answer', { call_id: callId, answer: text });
    await this.tf.answerQuestion(run.trueforge_session_id, live.turnId, threadId, callId, text, live.headers);
  }

  async cancel(runId: string): Promise<void> {
    const live = this.live.get(runId);
    // Reject pending approvals so nothing can be paid after a cancel.
    for (const a of this.store.approvals(runId).filter((x) => x.status === 'pending')) this.store.decideApproval(a.id, 'rejected');
    if (!live) return;
    live.cancelled = true;
    if (live.sessionId) await this.tf.cancel(live.sessionId).catch(() => undefined);
    live.abort.abort();
  }
}
