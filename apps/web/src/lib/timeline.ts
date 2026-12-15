/** Fold the run's event stream (TrueForge events + prg.* events) into compact timeline rows. */
import type { BusEvent } from './api';

export type Row =
  | { kind: 'narration'; key: string; thread: string; text: string; ts: string }
  | { kind: 'tool'; key: string; thread: string; name: string; args: string; ts: string; endTs?: string; result?: string; error?: boolean; approval?: 'pending' | 'approved' | 'rejected' }
  | { kind: 'subagent'; key: string; thread: string; name: string; ts: string; endTs?: string; output?: string; rows: Row[] }
  | { kind: 'question'; key: string; thread: string; callId: string; question: string; options: string[]; answer?: string; ts: string }
  | { kind: 'system'; key: string; text: string; tone: 'info' | 'warn' | 'error'; ts: string };

export interface Timeline {
  rows: Row[];
  sessionUrl: string | null;
}

interface Call { id: string; function?: { name?: string; arguments?: string } }

const SKIP_TOOLS = new Set(['create_sub_agent', 'ask_user_question']);

function shortArgs(name: string, raw: string): string {
  try {
    const a = JSON.parse(raw || '{}') as Record<string, unknown>;
    if (name === 'release_payment_batch' && Array.isArray(a.line_nos)) return a.line_nos.length > 20 ? `${a.line_nos.length} lines` : `lines ${a.line_nos.join(', ')}`;
    if (name === 'validate_draft') return `${String(a.kind ?? '')} draft, ${String(a.text ?? '').length} chars`;
    if (name === 'send_vendor_verification_request' || name === 'save_investigator_note') return String(a.vendor_id ?? '');
    return Object.entries(a).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ').slice(0, 80);
  } catch {
    return raw.slice(0, 80);
  }
}

function summarise(name: string, content: string): { text: string; error: boolean } {
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(content) as Record<string, unknown>; } catch { /* plain text */ }
  if (!body) return { text: content.split('\n')[0]?.slice(0, 160) ?? '', error: /^Refused|failed|not linked|Unknown/i.test(content) };
  // TrueForge wraps tool errors and human denials as {"error": [{type:"text", text}]} (text may itself be {"error": "..."}).
  if ('error' in body) {
    const parts = Array.isArray(body.error) ? (body.error as Array<{ text?: string }>).map((p) => p.text ?? '') : [String(body.error)];
    const msg = parts.map((t) => { try { return String((JSON.parse(t) as { error?: string }).error ?? t); } catch { return t; } }).join(' ');
    return { text: /denied/i.test(msg) ? `Not run. ${msg.replace(/^User denied tool call:\s*/i, '')}` : msg.slice(0, 200), error: true };
  }
  if (name === 'load_inputs' && body.rows) {
    const r = body.rows as Record<string, number>;
    return { text: `${r.payment_batch} lines, ${r.vendor_master} vendors, ${r.payment_history} history rows, ${r.emails} emails`, error: false };
  }
  if (name === 'run_checks') {
    if (body.stop) return { text: 'STOP: batch total does not match the control total', error: true };
    const h = body.headline as Record<string, string>;
    return { text: `Release ${h.release} · Held ${h.hold} · Review ${h.review}`, error: false };
  }
  if (name === 'get_flagged_lines' && Array.isArray(body.flagged_lines)) {
    const from = Number(body.offset) + 1;
    return { text: `Flagged lines ${from} to ${from + body.flagged_lines.length - 1} of ${String(body.flagged_total)}`, error: false };
  }
  if (name === 'read_vendor_emails') return { text: `${String(body.count)} email(s)`, error: false };
  if (name === 'check_domain') return { text: `${String(body.verdict)} (distance ${String(body.edit_distance)})`, error: false };
  if (name === 'validate_draft') return body.ok ? { text: 'Draft passed: every figure traced', error: false } : { text: `Unknown figures: ${(body.unknown_figures as string[]).join(', ')}`, error: true };
  if (name === 'release_payment_batch') return { text: `Released ${String(body.released)} lines · ${String(body.total)}`, error: false };
  if (name === 'send_vendor_verification_request') return { text: `Sent ${String(body.request_id)} to ${String(body.sent_to)}`, error: false };
  if (name === 'save_investigator_note') return { text: 'Note saved', error: false };
  return { text: content.slice(0, 160), error: false };
}

/** Rebuild the timeline from all events so far (cheap enough at demo sizes; called on 50 ms batches). */
export function buildTimeline(events: BusEvent[]): Timeline {
  const rows: Row[] = [];
  const subagents = new Map<string, Extract<Row, { kind: 'subagent' }>>();
  const narration = new Map<string, Extract<Row, { kind: 'narration' }>>();
  const tools = new Map<string, Extract<Row, { kind: 'tool' }>>();
  const calls = new Map<string, Call & { thread: string; ts: string; msg: string }>();
  const questions = new Map<string, Extract<Row, { kind: 'question' }>>();
  const approvalByCall = new Map<string, string>();
  const indexToId = new Map<string, string>();
  let sessionUrl: string | null = null;

  const target = (thread: string): Row[] => subagents.get(thread)?.rows ?? rows;
  const flushCalls = (msgId: string): void => {
    for (const c of calls.values()) {
      if (c.msg !== msgId || tools.has(c.id)) continue;
      const name = c.function?.name ?? 'tool';
      if (SKIP_TOOLS.has(name)) continue;
      const row: Extract<Row, { kind: 'tool' }> = { kind: 'tool', key: c.id, thread: c.thread, name, args: shortArgs(name, c.function?.arguments ?? ''), ts: c.ts };
      tools.set(c.id, row);
      target(c.thread).push(row);
    }
  };

  for (const e of events) {
    const p = e.payload;
    const thread = String(p.thread_id ?? 'main');
    switch (e.type) {
      case 'prg.session':
        sessionUrl = String(p.url);
        rows.push({ kind: 'system', key: `s${e.seq}`, text: `TrueForge session started on ${String(p.model)}`, tone: 'info', ts: e.ts });
        break;
      case 'prg.attempt_failed':
        rows.push({ kind: 'system', key: `s${e.seq}`, text: `${String(p.model)} attempt ${String(p.attempt)} failed (${p.kind === 'next-model' ? 'switching model' : 'retrying'}): ${String(p.error).slice(0, 140)}`, tone: 'warn', ts: e.ts });
        break;
      case 'thread.created': {
        const info = (p.agent_info ?? {}) as { name?: string };
        const row: Extract<Row, { kind: 'subagent' }> = { kind: 'subagent', key: thread, thread: 'main', name: info.name ?? 'subagent', ts: e.ts, rows: [] };
        subagents.set(thread, row);
        rows.push(row);
        break;
      }
      case 'thread.done': {
        const row = subagents.get(thread);
        if (row) {
          row.endTs = e.ts;
          const out = (p.state as { output?: { content?: unknown } } | undefined)?.output?.content;
          row.output = typeof out === 'string' ? out : undefined;
        }
        break;
      }
      case 'model.message':
      case 'model.message.delta': {
        const id = String(p.id);
        const content = typeof p.content === 'string' ? p.content : '';
        if (content) {
          let row = narration.get(id);
          if (!row) {
            row = { kind: 'narration', key: `n${id}`, thread, text: '', ts: e.ts };
            narration.set(id, row);
            target(thread).push(row);
          }
          row.text = e.type === 'model.message' && row.text === '' ? content : e.type === 'model.message' ? row.text : row.text + content;
        }
        for (const raw of (p.tool_calls ?? []) as Array<Call & { index?: number }>) {
          // Follow-up deltas carry only `index`; map it back to the call id seen first.
          const idxKey = `${id}#${raw.index ?? 0}`;
          if (raw.id) indexToId.set(idxKey, raw.id);
          const c = { ...raw, id: raw.id ?? indexToId.get(idxKey) ?? idxKey };
          const prev = calls.get(c.id);
          const fn = { name: c.function?.name ?? prev?.function?.name, arguments: `${prev?.function?.arguments ?? ''}${c.function?.arguments ?? ''}` };
          if (e.type === 'model.message' && c.function?.arguments !== undefined) fn.arguments = c.function.arguments;
          calls.set(c.id, { id: c.id, function: fn, thread, ts: prev?.ts ?? e.ts, msg: id });
        }
        if (p.finish_reason) flushCalls(id);
        break;
      }
      case 'tool.approval_required':
      case 'tool.response_required':
        for (const c of calls.values()) flushCalls(c.msg);
        break;
      case 'tool.response': {
        const id = String(p.tool_call_id);
        for (const c of calls.values()) flushCalls(c.msg);
        const row = tools.get(id);
        if (row) {
          const s = summarise(row.name, typeof p.content === 'string' ? p.content : JSON.stringify(p.content ?? ''));
          row.result = s.text;
          row.error = s.error;
          row.endTs = e.ts;
        }
        break;
      }
      case 'prg.approval': {
        const row = tools.get(String(p.approval_id).split('-').slice(1).join('-'));
        approvalByCall.set(String(p.approval_id), String(p.approval_id).split('-').slice(1).join('-'));
        if (row) row.approval = 'pending';
        break;
      }
      case 'prg.approval_decided': {
        const row = tools.get(approvalByCall.get(String(p.approval_id)) ?? '');
        if (row) row.approval = p.decision === 'approved' ? 'approved' : 'rejected';
        break;
      }
      case 'prg.question': {
        const row: Extract<Row, { kind: 'question' }> = { kind: 'question', key: `q${String(p.call_id)}`, thread: String(p.thread_id ?? 'main'), callId: String(p.call_id), question: String(p.question), options: (p.options as unknown[] ?? []).map(String), ts: e.ts };
        questions.set(row.callId, row);
        rows.push(row);
        break;
      }
      case 'prg.answer': {
        const row = questions.get(String(p.call_id));
        if (row) row.answer = String(p.answer);
        break;
      }
      case 'prg.override':
        rows.push({ kind: 'system', key: `s${e.seq}`, text: `Reviewer chose to release REVIEW line${(p.line_nos as number[]).length === 1 ? '' : 's'} ${(p.line_nos as number[]).join(', ')} anyway: "${String(p.reason)}". Asking the agent to release ${(p.line_nos as number[]).length === 1 ? 'it' : 'them'} (needs approval).`, tone: 'warn', ts: e.ts });
        break;
      case 'prg.rerun':
        rows.push({ kind: 'system', key: `s${e.seq}`, text: `${String(p.by_name)} fixed ${(p.fixes as string[]).length} line${(p.fixes as string[]).length === 1 ? '' : 's'} and re-ran the batch as a new run. ${String(p.control_total)}.`, tone: 'info', ts: e.ts });
        break;
      case 'prg.bank_file':
        rows.push({ kind: 'system', key: `s${e.seq}`, text: `${String(p.by_name)} generated the bank file ${String(p.file_name)} (${String(p.line_count)} payments). The run is locked.`, tone: 'info', ts: e.ts });
        break;
      case 'prg.status':
        if (p.status === 'failed') rows.push({ kind: 'system', key: `s${e.seq}`, text: `Run failed: ${String(p.error ?? 'unknown error')}`, tone: 'error', ts: e.ts });
        if (p.status === 'cancelled') rows.push({ kind: 'system', key: `s${e.seq}`, text: 'Run cancelled. Pending approvals were rejected.', tone: 'warn', ts: e.ts });
        if (p.status === 'completed') rows.push({ kind: 'system', key: `s${e.seq}`, text: 'Run finished.', tone: 'info', ts: e.ts });
        break;
      default:
        break;
    }
  }
  return { rows, sessionUrl };
}
