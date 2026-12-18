import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import * as history from '../lib/background/history-handler';
import * as db from '../lib/db/client';
import * as supabase from '../lib/sync/supabase-client';
import { createSyncGroup, getSyncDeviceId, joinSyncGroup } from '../lib/sync/pairing';
import { pullFromSupabase } from '../lib/sync/sync-engine';

const CODE = 'ABC234';
const GROUP = 'target-group';
const success = { data: { ok: true, group_id: GROUP } };

afterEach(() => mock.restore());

function device(version = '4') {
  const localId = crypto.randomUUID();
  const config = new Map([['device_id', localId], ['remote_schema_version', version]]);
  spyOn(history, 'getOrCreateDeviceId').mockResolvedValue(localId);
  spyOn(db, 'getConfig').mockImplementation(async (key) => config.get(key) ?? null);
  spyOn(db, 'setConfig').mockImplementation(async (key, value) => { config.set(key, value); });
  const save = async (entries: Record<string, string>) => {
    for (const [key, value] of Object.entries(entries)) config.set(key, value);
  };
  const writes = spyOn(db, 'setConfigs').mockImplementation(save);
  spyOn(supabase, 'isSupabaseConfigured').mockReturnValue(true);
  return { localId, config, save, writes };
}

test('automatic schema setup applies the same pairing authorization SQL as the migration', async () => {
  const sql = await Bun.file(new URL('../supabase/migrations/004_device_registration_proof.sql', import.meta.url)).text();
  const setup = await Bun.file(new URL('../supabase/functions/setup-schema/index.ts', import.meta.url)).text();
  const statements = sql.trim().replace(/^BEGIN;\n+|\n+COMMIT;$/g, '');
  expect(setup).toContain(`\`${statements}\``);
});

test.each(['create', 'join'] as const)('replays the same durable registration after a failed local %s save', async (mode) => {
  const { localId, config, writes } = device();
  const calls: Record<string, string>[] = [];
  const operation = mode === 'create' ? createSyncGroup : () => joinSyncGroup(CODE);
  spyOn(supabase, 'getSupabaseClient').mockReturnValue({
    rpc: async (name: string, params: Record<string, string>) => {
      expect(name).toBe(`${mode}_sync_group`);
      expect(JSON.parse(config.get('pending_pairing')!)).toEqual({
        mode, code: params.p_code, deviceId: params.p_device_id, secret: params.p_device_secret,
      });
      calls.push(params);
      if (params.p_device_id === localId) return { data: { ok: false, error: 'device_already_registered' } };
      return success;
    },
  } as unknown as SupabaseClient);
  writes.mockRejectedValueOnce(new Error('storage unavailable'));

  await expect(operation()).rejects.toThrow('storage unavailable');
  expect(await getSyncDeviceId()).toBe(localId);
  const { groupId, deviceId } = await operation();
  expect(calls[2]).toEqual(calls[1]);
  expect(groupId).toBe(GROUP);
  expect(deviceId).not.toBe(localId);
  expect(config.get('device_id')).toBe(localId);
  expect(config.get('sync_device_secret')).toBe(calls[1]?.p_device_secret);
  expect(config.get('pending_pairing')).toBe('');
  expect(await getSyncDeviceId()).toBe(deviceId);
});

test('does not send a pairing RPC when setup reports an older schema', async () => {
  const { config } = device('3');
  const fetchStub = Object.assign(async () => Response.json({ ok: true, version: '3' }), { preconnect: fetch.preconnect });
  spyOn(globalThis, 'fetch').mockImplementation(fetchStub);
  const getClient = spyOn(supabase, 'getSupabaseClient').mockImplementation(() => { throw new Error('Unexpected RPC'); });

  await expect(joinSyncGroup(CODE)).rejects.toThrow('schema is not ready');
  expect(getClient).not.toHaveBeenCalled();
  expect(config.get('remote_schema_version')).toBe('3');
});

test('preserves a pending registration when the server RPC cache is not ready', async () => {
  device();
  const rpc = mock().mockResolvedValueOnce({ error: { code: 'PGRST202' } }).mockResolvedValueOnce(success);
  spyOn(supabase, 'getSupabaseClient').mockReturnValue({ rpc } as unknown as SupabaseClient);
  await expect(joinSyncGroup(CODE)).rejects.toThrow('schema is not ready');
  await expect(joinSyncGroup(CODE)).resolves.toMatchObject({ groupId: GROUP });
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
});

test('finishes an in-flight pull before starting a pairing change and resetting its cursor', async () => {
  const { config, writes, localId } = device();
  config.set('group_id', 'old-group');
  config.set('pairing_code', 'OLD234');
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<{ data: object[] }>();
  const rpc = mock(async () => success);
  const query = {
    select: () => query, eq: () => query, neq: mock(() => query), or: () => query,
    order: () => query, limit: () => { entered.resolve(); return response.promise; },
  };
  spyOn(supabase, 'getSupabaseClient').mockReturnValue({
    rpc, from: (table: string) => table === 'devices'
      ? { select: () => ({ eq: () => ({ order: async () => ({ data: [] }) }) }) }
      : query,
  } as unknown as SupabaseClient);
  spyOn(console, 'error').mockImplementation(() => {});

  const pull = pullFromSupabase();
  await entered.promise;
  const change = joinSyncGroup(CODE);
  await Promise.resolve();
  expect(rpc).not.toHaveBeenCalled();
  expect(query.neq).toHaveBeenCalledWith('device_id', localId);
  const at = '2026-12-18T00:00:00.000Z';
  response.resolve({ data: [{ id: 'old-row', created_at: at }] });
  await pull;
  await change;
  expect(writes).toHaveBeenNthCalledWith(1, { last_pull_at: at, last_pull_id: 'old-row' });
  expect(config.get('group_id')).toBe(GROUP);
  expect(config.get('last_pull_at')).toBe('');
});
