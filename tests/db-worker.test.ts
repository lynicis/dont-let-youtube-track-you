import { expect, test } from 'bun:test';
import type { DbResponse } from '../lib/db/types';

test('SQLite worker rejects malformed numeric parameters before executing queries', async () => {
  const worker = new Worker(new URL('../lib/db/worker.ts', import.meta.url).href);
  function reply() {
    const { promise, resolve, reject } = Promise.withResolvers<DbResponse>();
    worker.addEventListener('message', ({ data }) => resolve(data), { once: true });
    worker.addEventListener('error', reject, { once: true });
    return promise;
  }
  async function request(operation: string, params: object) {
    const response = reply();
    worker.postMessage({ type: 'db-request', requestId: 'test', operation, params });
    return response;
  }

  try {
    expect(await reply()).toMatchObject({ requestId: '__init__', ok: true });
    const url = 'https://www.youtube.com/watch?v=test';
    const visitedAt = 1000;
    expect(await request('insertHistory', {
      entry: { id: 'visit', url, page_type: 'video', visited_at: visitedAt, device_id: 'test-device' },
    })).toMatchObject({ ok: true });
    expect(await request('updateDuration', { url, visitedAt, durationSeconds: 0 })).toMatchObject({ ok: true });
    for (const [operation, params] of [
      ['updateDuration', { url, visitedAt: String(visitedAt), durationSeconds: 60 }],
      ['updateDuration', { url, visitedAt, durationSeconds: -1 }],
      ['updateDuration', { url, visitedAt, durationSeconds: 1.5 }],
      ['getRecentHistory', { limit: '10', offset: 0 }],
      ['markSynced', { ids: ['visit'], timestamp: '1000' }],
    ] as const) {
      expect(await request(operation, params)).toMatchObject({ ok: false, error: 'Expected a non-negative integer.' });
    }
    expect(await request('getRecentHistory', { limit: 1, offset: 0 })).toMatchObject({
      ok: true, data: [{ id: 'visit', duration_seconds: 0, synced_at: null }],
    });
    expect(await request('setConfig', { entries: { group_id: "old'group", pending_pairing: 'pending' } }))
      .toMatchObject({ ok: true });
    expect(await request('setConfig', { entries: { group_id: 'new-group', pending_pairing: null } }))
      .toMatchObject({ ok: false });
    expect(await request('getConfig', { key: 'group_id' })).toMatchObject({ ok: true, data: "old'group" });
    expect(await request('getConfig', { key: 'pending_pairing' })).toMatchObject({ ok: true, data: 'pending' });
  } finally {
    worker.terminate();
  }
});
