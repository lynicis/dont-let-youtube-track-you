import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import * as db from '../lib/db/client';
import * as supabase from '../lib/sync/supabase-client';
import { getSyncDeviceId, joinSyncGroup } from '../lib/sync/pairing';

afterEach(() => mock.restore());

test('automatic schema setup applies the same pairing authorization SQL as the migration', async () => {
  const sql = await Bun.file(new URL('../supabase/migrations/003_pairing_authorization.sql', import.meta.url)).text();
  const setup = await Bun.file(new URL('../supabase/functions/setup-schema/index.ts', import.meta.url)).text();
  const statements = sql.trim().replace(/^BEGIN;\n+|\n+COMMIT;$/g, '');
  expect(setup).toContain(`\`${statements}\``);
});

test('can pair an existing installation without an old code while preserving its local device ID', async () => {
  const localId = crypto.randomUUID();
  const config = new Map([['device_id', localId], ['remote_schema_version', '3']]);
  spyOn(db, 'getConfig').mockImplementation(async (key) => config.get(key) ?? null);
  spyOn(db, 'setConfig').mockImplementation(async (key, value) => { config.set(key, value); });
  const calls: Record<string, string | null>[] = [];
  spyOn(supabase, 'getSupabaseClient').mockReturnValue({
    rpc: async (name: string, params: Record<string, string | null>) => {
      expect(name).toBe('join_sync_group');
      calls.push(params);
      if (params.p_device_id === localId) return { data: { ok: false, error: 'device_already_registered' } };
      return { data: { ok: true, group_id: 'target-group' } };
    },
  } as unknown as SupabaseClient);

  const { groupId, deviceId } = await joinSyncGroup('ABC234');
  expect(calls).toEqual([
    { p_code: 'ABC234', p_device_id: localId, p_device_name: expect.any(String), p_previous_code: null },
    { p_code: 'ABC234', p_device_id: deviceId, p_device_name: expect.any(String), p_previous_code: null },
  ]);
  expect(groupId).toBe('target-group');
  expect(deviceId).not.toBe(localId);
  expect(config.get('device_id')).toBe(localId);
  expect(await getSyncDeviceId()).toBe(deviceId);
});
