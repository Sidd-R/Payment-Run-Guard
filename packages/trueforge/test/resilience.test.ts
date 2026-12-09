import { describe, expect, it } from 'vitest';
import { AttemptFailed, classifyFailure, coversSpec, HttpError, MessageBuffer, withFallback } from '../src/index.ts';

describe('classifyFailure', () => {
  it('retries transient failures and skips to the next model on auth / unknown model / refused', () => {
    expect(classifyFailure(429, '')).toBe('retry');
    expect(classifyFailure(503, '')).toBe('retry');
    expect(classifyFailure(undefined, 'The operation timed out')).toBe('retry');
    expect(classifyFailure(401, '')).toBe('next-model');
    expect(classifyFailure(undefined, '[Model Error] Request failed (401): Unauthorized')).toBe('next-model');
    expect(classifyFailure(undefined, 'unknown model foo/bar')).toBe('next-model');
    expect(classifyFailure(undefined, 'fetch failed ECONNREFUSED')).toBe('next-model');
  });
});

describe('withFallback', () => {
  const noSleep = { sleep: async () => undefined };

  it('retries a transient failure twice with 1s then 3s backoff, then falls back', async () => {
    const waits: number[] = [];
    const calls: string[] = [];
    const r = await withFallback(['a', 'b'], async (m) => {
      calls.push(m);
      if (m === 'a') throw new HttpError('POST', '/x', 503, 'busy');
      return 'ok';
    }, { sleep: async (ms) => { waits.push(ms); } });
    expect(calls).toEqual(['a', 'a', 'a', 'b']);
    expect(waits).toEqual([1000, 3000]);
    expect(r).toEqual({ model: 'b', value: 'ok' });
  });

  it('falls back immediately on 401 without retrying', async () => {
    const calls: string[] = [];
    const r = await withFallback(['a', 'b'], async (m) => {
      calls.push(m);
      if (m === 'a') throw new AttemptFailed('[Model Error] Request failed (401): Unauthorized', 401);
      return 1;
    }, noSleep);
    expect(calls).toEqual(['a', 'b']);
    expect(r.model).toBe('b');
  });

  it('stops when cancelled and reports exhaustion', async () => {
    await expect(withFallback(['a'], async () => 1, { shouldStop: () => true })).rejects.toThrow('cancelled');
    await expect(withFallback(['a'], async () => { throw new AttemptFailed('unknown model', 404); }, noSleep)).rejects.toThrow(/All models failed/);
  });
});

describe('client helpers', () => {
  it('compares stored agent manifests as supersets', () => {
    expect(coversSpec({ a: 1, b: [1, 2], extra: true }, { a: 1, b: [1, 2] })).toBe(true);
    expect(coversSpec({ a: 1, b: [1] }, { a: 1, b: [1, 2] })).toBe(false);
  });
  it('assembles tool calls from streamed deltas', () => {
    const b = new MessageBuffer();
    b.feed({ type: 'model.message', id: 'm1' });
    b.feed({ type: 'model.message.delta', id: 'm1', tool_calls: [{ id: 'c1', function: { name: 'release_payment_batch', arguments: '{"line_nos":[2,' } }] });
    b.feed({ type: 'model.message.delta', id: 'm1', tool_calls: [{ id: 'c1', function: { arguments: '3]}' } }] });
    expect(b.findCall('c1')).toEqual({ name: 'release_payment_batch', args: { line_nos: [2, 3] } });
  });
});
