import type { Bucket, Results, RuleCode } from '@prg/engine';

export type RunStatus = 'running' | 'waiting_approval' | 'waiting_input' | 'completed' | 'failed' | 'cancelled';

export interface Run {
  id: string;
  created_at: string;
  finished_at: string | null;
  status: RunStatus;
  instruction: string;
  input_name: string;
  trueforge_session_id: string | null;
  trueforge_url: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number;
  summary: { text: string; validated?: boolean } | null;
  error: string | null;
}

export interface RunListItem extends Run {
  headline: (Results['headline'] & { stop: { difference: number } | null }) | null;
}

export interface Approval {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'used';
  created_at: string;
  decided_at: string | null;
}

export interface Payment { receipt_id: string; line_no: number; vendor_id: string; amount_paise: number; created_at: string; rail: string; status: string; rail_ref: string | null; utr: string | null; detail: string | null }
export interface VerificationRequest { id: string; vendor_id: string; to_domain: string; message: string; created_at: string }

/** One earlier batch behind a vendor's risk score. */
export interface RiskEvent { batch_id: string; run_id: string; payment_date: string; lines: number; codes: RuleCode[]; points: number }
export interface VendorRisk { vendor_id: string; name: string; score: number; level: 'low' | 'medium' | 'high'; batches: number; lines: number; codes: RuleCode[]; last_flagged: string; history: RiskEvent[] }

/** A person cleared a REVIEW line with a reason. revoked_at is set once undone. */
export interface OverrideRow { id: string; run_id: string; line_no: number; reason: string; by_name: string; created_at: string; revoked_at: string | null }

export interface RunDetail {
  /** Risk per vendor in this run, from other batches. */
  vendor_risk: Record<string, VendorRisk>;
  run: Run;
  live: boolean;
  files: Array<{ kind: string; filename: string; sha256: string }>;
  results: Results | null;
  notes: Record<string, string>;
  approvals: Approval[];
  payments: Payment[];
  /** Every override, including undone ones. */
  overrides: OverrideRow[];
  verification_requests: VerificationRequest[];
}

export interface Dashboard {
  batches: Array<{ batch_id: string; payment_date: string; runs: number; latest_run_id: string; stopped: boolean; released: Bucket; held: Bucket; review: Bucket; awaiting: Bucket; unusual: number }>;
  runs: number;
  stopped: number;
  totals: { released: Bucket; held: Bucket; review: Bucket; awaiting: Bucket };
  vendors: Array<{ vendor_id: string; name: string; lines: number; amount: number; codes: RuleCode[]; risk: VendorRisk | null }>;
  rules: Array<{ code: RuleCode; label: string; count: number }>;
}

export interface BusEvent {
  seq: number;
  ts: string;
  type: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw TrueForge event payloads
  payload: Record<string, any>;
}

export interface Issue { file: string; row?: number; column?: string; message: string }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly issues: Issue[] = []) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const body = (await res.json().catch(() => ({}))) as { error?: string; issues?: Issue[] };
  if (!res.ok) throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status, body.issues);
  return body as T;
}

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const api = {
  health: () => call<{ server: string; trueforge: string; mcp: string; model: string; trueforge_url: string }>('/api/health'),
  samples: () => call<{ samples: Array<{ name: string; description: string }> }>('/api/samples'),
  sampleFiles: (name: string) => call<{ files: Record<string, string> }>(`/api/samples/${name}/files`),
  runs: () => call<{ runs: RunListItem[] }>('/api/runs'),
  dashboard: () => call<Dashboard>('/api/dashboard'),
  bank: () => call<{ live_payments: number }>('/api/bank'),
  resetBank: () => call<{ cleared: number }>('/api/bank/reset', json({ confirm: true })),
  auditCsvUrl: (id: string): string => `/api/runs/${id}/audit.csv`,
  run: (id: string) => call<RunDetail>(`/api/runs/${id}`),
  file: async (id: string, name: string): Promise<string> => {
    const res = await fetch(`/api/runs/${id}/file?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new ApiError(`Could not load ${name}`, res.status);
    return res.text();
  },
  startRun: (form: FormData) => call<{ id: string }>('/api/runs', { method: 'POST', body: form }),
  decide: (id: string, approvalId: string, decision: 'approve' | 'reject', reason?: string) => call(`/api/runs/${id}/approvals/${approvalId}`, json({ decision, reason })),
  answer: (id: string, callId: string, answer: string, threadId: string) => call(`/api/runs/${id}/questions/${callId}`, json({ answer, thread_id: threadId })),
  cancel: (id: string) => call(`/api/runs/${id}/cancel`, { method: 'POST' }),
  override: (id: string, lineNo: number, reason: string, by: string) => call<{ override: OverrideRow }>(`/api/runs/${id}/overrides`, json({ line_no: lineNo, reason, by })),
  undoOverride: (id: string, lineNo: number) => call(`/api/runs/${id}/overrides/${lineNo}`, { method: 'DELETE' }),
  payOverrides: (id: string) => call<{ line_nos: number[] }>(`/api/runs/${id}/overrides/release`, json({ confirm: true })),
};
