/**
 * TrueForge REST + SSE client. Adapted from ForgePilot Round 1
 * (src/trueforge/client.ts). Changes: per-run MCP headers
 * (x-tfg-mcp-headers) on every turn request, ask-user answers, agent sync
 * by name, and the pause handled inline because the stream stays open.
 */
import { readSse } from './sse.ts';
import type { WireAgentSpec, WireEvent } from './wire.ts';

export class HttpError extends Error {
  constructor(method: string, path: string, readonly status: number, readonly body: string) {
    super(`TrueForge ${method} ${path} failed (${status}): ${body.slice(0, 300)}`);
    this.name = 'HttpError';
  }
}

/** True when `stored` holds every value of `sent` (TrueForge adds defaults on save). */
export function coversSpec(stored: unknown, sent: unknown): boolean {
  if (Array.isArray(sent)) {
    return Array.isArray(stored) && stored.length === sent.length && sent.every((x, i) => coversSpec(stored[i], x));
  }
  if (typeof sent === 'object' && sent !== null) {
    if (typeof stored !== 'object' || stored === null) return false;
    const rec = stored as Record<string, unknown>;
    return Object.entries(sent).every(([k, v]) => v === undefined || coversSpec(rec[k], v));
  }
  return stored === sent;
}

export interface TurnTerminal {
  status: string;
  message?: string;
}

export class TrueForgeClient {
  constructor(readonly baseUrl: string, private readonly timeoutMs = 60_000) {}

  async request(method: string, path: string, body?: unknown, opts: { signal?: AbortSignal; headers?: Record<string, string>; stream?: boolean } = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: opts.signal ?? (opts.stream ? undefined : AbortSignal.timeout(this.timeoutMs)),
      });
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      const cause = (err as { cause?: { code?: string } }).cause?.code ?? '';
      throw new Error(`TrueForge ${method} ${path} failed: ${err instanceof Error ? err.message : String(err)} ${cause}`.trim());
    }
    if (!res.ok) throw new HttpError(method, path, res.status, await res.text().catch(() => ''));
    return res;
  }

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await (await this.request(method, path, body)).json()) as T;
  }

  async healthy(): Promise<boolean> {
    try { await this.request('GET', '/api/v1/models'); return true; } catch { return false; }
  }

  async models(): Promise<string[]> {
    return (await this.json<{ data: Array<{ name: string }> }>('GET', '/api/v1/models')).data.map((m) => m.name);
  }

  /** Create or update the named agent so the registry holds `spec`. */
  async syncAgent(name: string, description: string, spec: WireAgentSpec): Promise<'created' | 'updated' | 'unchanged'> {
    const list = await this.json<{ data: Array<{ id: string; name: string; manifest?: unknown }> }>('GET', '/api/v1/agents');
    const agent = list.data.find((a) => a.name === name);
    if (!agent) {
      await this.request('POST', '/api/v1/agents', { name, description, manifest: spec });
      return 'created';
    }
    if (coversSpec(agent.manifest, spec)) return 'unchanged';
    await this.request('PUT', `/api/v1/agents/${agent.id}`, { manifest: spec, description });
    return 'updated';
  }

  async registerMcpServer(name: string, url: string, description: string, token: string): Promise<void> {
    await this.request('PUT', '/api/v1/settings/mcp-servers', {
      manifest: { type: 'remote', name, url, description, auth: { type: 'header', headers: { Authorization: `Bearer ${token}` } } },
    });
  }

  /** Session bound to a registry agent (shows under the agent in the UI) or with an inline spec. */
  async createSession(agent: { name: string } | { spec: WireAgentSpec }, metadata?: Record<string, string>): Promise<string> {
    return (await this.json<{ data: { id: string } }>('POST', '/api/v1/sessions', { agent, metadata })).data.id;
  }

  async cancel(sessionId: string): Promise<void> {
    await this.request('POST', `/api/v1/sessions/${sessionId}/cancel`, {});
  }

  async sendEvents(sessionId: string, turnId: string, events: unknown[], headers?: Record<string, string>): Promise<void> {
    await this.request('POST', `/api/v1/sessions/${sessionId}/turns/${turnId}/events`, { events }, { headers });
  }

  async answerApproval(sessionId: string, turnId: string, threadId: string, toolCallId: string, allow: boolean, reason: string, headers?: Record<string, string>): Promise<void> {
    await this.sendEvents(sessionId, turnId, [{
      type: 'user.tool_approval', thread_id: threadId, tool_call_id: toolCallId,
      approval: allow ? { status: 'allow' } : { status: 'deny', reason },
    }], headers);
  }

  async answerQuestion(sessionId: string, turnId: string, threadId: string, toolCallId: string, content: string, headers?: Record<string, string>): Promise<void> {
    await this.sendEvents(sessionId, turnId, [{ type: 'user.tool_response', thread_id: threadId, tool_call_id: toolCallId, content }], headers);
  }

  /**
   * Start a turn and stream it to turn.done. Pauses (approval / ask-user)
   * arrive as events while the stream stays open; the caller answers them
   * from onEvent. A dropped stream is resubscribed from the last event id.
   */
  async streamTurn(sessionId: string, input: string, onEvent: (e: WireEvent, turnId: string) => void | Promise<void>, opts: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<TurnTerminal> {
    let res = await this.request('POST', `/api/v1/sessions/${sessionId}/turns`, { input: [{ type: 'user.message', content: input }], stream: true }, { ...opts, stream: true });
    let turnId = '';
    let lastId = '';
    let drops = 0;
    for (;;) {
      for await (const e of readSse(res)) {
        if (e.id) lastId = e.id;
        if (e.type === 'turn.created' && e.turn_id) turnId = e.turn_id;
        await onEvent(e, turnId);
        if (e.type === 'turn.done') return { status: e.state?.status ?? 'done', message: e.state?.message ?? undefined };
      }
      if (opts.signal?.aborted) throw new Error('Turn stream aborted.');
      if (!turnId || ++drops > 30) throw new Error('Turn stream ended before turn.done arrived.');
      await new Promise((r) => setTimeout(r, Math.min(1000 * drops, 5000)));
      res = await this.request('GET', `/api/v1/sessions/${sessionId}/turns/${turnId}/subscribe?after_event_id=${encodeURIComponent(lastId)}`, undefined, { ...opts, stream: true });
    }
  }
}
