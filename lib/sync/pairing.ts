/**
 * Device pairing — create/join/leave sync groups via Supabase.
 *
 * A "sync group" is a set of devices that share encrypted browsing
 * history. The first device creates a group and receives a 6-char
 * alphanumeric pairing code; other devices join by entering that code.
 */

import { getSupabaseClient } from './supabase-client';
import { getOrCreateDeviceId } from '../background/history-handler';
import { ensureRemoteSchema } from './migrations';
import * as db from '../db/client';
import { getLicenseState, deactivateKey } from '../licensing/license-manager';
import { FREE_DEVICE_LIMIT } from '../licensing/types';
import { serialQueue } from '../serial-queue';

// Characters used for pairing codes.
// Ambiguous characters (0/O, 1/I/L) are excluded to avoid typos.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

/** Result shape returned by the security-definer group RPCs. */
type GroupRpcResult = { ok: boolean; error?: string; group_id?: string };
type PendingPairing = { mode: 'create' | 'join'; code: string; deviceId: string; secret: string };

const PENDING_PAIRING = 'pending_pairing';
const DEVICE_SECRET = 'sync_device_secret';
export const serializePairing = serialQueue();

export async function getSyncDeviceId(): Promise<string> {
  return (await db.getConfig('sync_device_id')) || getOrCreateDeviceId();
}

/**
 * Generate a random 6-character alphanumeric pairing code.
 * Uses `crypto.getRandomValues` for secure randomness.
 */
export function generatePairingCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

/**
 * Derive a human-readable device name from the current user agent string.
 * Returns something like "Chrome on macOS" or "Firefox on Windows".
 */
export function getDeviceName(): string {
  const ua = navigator.userAgent;

  // Detect browser
  let browser = 'Unknown Browser';
  if (ua.includes('Firefox/')) {
    browser = 'Firefox';
  } else if (ua.includes('Edg/')) {
    browser = 'Edge';
  } else if (ua.includes('Chrome/')) {
    browser = 'Chrome';
  } else if (ua.includes('Safari/') && !ua.includes('Chrome/')) {
    browser = 'Safari';
  }

  // Detect OS
  let os = 'Unknown OS';
  if (ua.includes('Mac OS X') || ua.includes('Macintosh')) {
    os = 'macOS';
  } else if (ua.includes('Windows')) {
    os = 'Windows';
  } else if (ua.includes('Linux')) {
    os = 'Linux';
  } else if (ua.includes('Android')) {
    os = 'Android';
  } else if (ua.includes('iPhone') || ua.includes('iPad')) {
    os = 'iOS';
  } else if (ua.includes('CrOS')) {
    os = 'ChromeOS';
  }

  return `${browser} on ${os}`;
}

export const createSyncGroup = serializePairing(() => pair('create'));
export const joinSyncGroup = serializePairing(async (code: string) => {
  const normalized = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!/^[A-Z2-9]{6}$/.test(normalized)) throw new Error('Enter a valid six-character pairing code.');
  const { groupId, deviceId } = await pair('join', normalized);
  return { groupId, deviceId };
});

async function pair(mode: PendingPairing['mode'], code?: string) {
  await ensureRemoteSchema();
  const supabase = getSupabaseClient();
  const pending = await db.getConfig(PENDING_PAIRING);
  let attempt: PendingPairing = pending ? JSON.parse(pending) : {
    mode,
    code: code ?? generatePairingCode(),
    deviceId: await getSyncDeviceId(),
    secret: (await db.getConfig(DEVICE_SECRET)) || crypto.randomUUID(),
  };

  if (attempt.mode !== mode || (mode === 'join' && attempt.code !== code)) {
    throw new Error('Retry the previous pairing operation before starting a new one.');
  }

  for (let i = 0; i < 5; i++) {
    // An RPC can commit even if its response or the local write is lost.
    await db.setConfig(PENDING_PAIRING, JSON.stringify(attempt));
    const params = {
      p_code: attempt.code,
      p_device_id: attempt.deviceId,
      p_device_name: getDeviceName(),
      p_device_secret: attempt.secret,
    };
    const { data, error } = await supabase.rpc(mode === 'create' ? 'create_sync_group' : 'join_sync_group', params);
    if (error?.code === 'PGRST202') throw new Error('The server pairing schema is not ready. Try again later.');
    if (error) throw new Error(`Failed to ${mode} sync group: ${error.message}`);

    let result = data as GroupRpcResult | null;
    if (mode === 'join' && result?.error === 'device_limit') {
      const license = await getLicenseState();
      if (license.status === 'active' && license.key) {
        const verified = await supabase.functions.invoke<GroupRpcResult>('join-pro-sync', {
          body: { ...params, key: license.key, instance_id: license.instanceId },
        });
        if (verified.error) throw new Error('Could not verify Pro Sync. Try again later.');
        result = verified.data;
      }
    }

    if (result?.ok && result.group_id) {
      await db.setConfigs({
        group_id: result.group_id,
        pairing_code: attempt.code,
        sync_device_id: attempt.deviceId,
        [DEVICE_SECRET]: attempt.secret,
        [PENDING_PAIRING]: '',
        last_pull_at: '',
        last_pull_id: '',
      });
      return { groupId: result.group_id, pairingCode: attempt.code, deviceId: attempt.deviceId };
    }

    if (!result?.error) throw new Error(`Failed to ${mode} sync group: unknown error.`);
    await db.setConfig(PENDING_PAIRING, '');
    if (result.error === 'device_already_registered') {
      attempt = { ...attempt, deviceId: crypto.randomUUID(), secret: crypto.randomUUID() };
    } else if (mode === 'create' && result.error === 'code_taken') {
      attempt = { ...attempt, code: generatePairingCode() };
    } else if (result.error === 'not_found') {
      throw new Error('Sync group not found. Check the pairing code and try again.');
    } else if (result.error === 'device_limit') {
      throw new Error(`Free plan supports up to ${FREE_DEVICE_LIMIT} devices. Upgrade to Pro Sync to add more.`);
    } else {
      throw new Error(`Failed to ${mode} sync group: ${result.error}`);
    }
  }

  throw new Error(`Failed to ${mode} sync group: could not allocate a registration.`);
}

/**
 * Leave the current sync group.
 *
 * Keeps the remote device row and its history (other devices keep seeing
 * their own history) and clears local pairing config and pull cursors.
 */
export const leaveSyncGroup = serializePairing(async () => {
  try {
    await deactivateKey();
  } catch (err) {
    console.error('[pairing] license deactivation on leave failed:', err);
  }

  // Keep the registration proof so this device can later move to another group.
  await db.setConfigs({ group_id: '', pairing_code: '', last_pull_at: '', last_pull_id: '' });
});

/**
 * Get the current sync/pairing status including all devices in the group.
 */
export async function getSyncStatus(): Promise<{
  isPaired: boolean;
  groupId: string | null;
  pairingCode: string | null;
  deviceCount: number;
  devices: Array<{ id: string; name: string; lastSeen: string }>;
}> {
  const groupId = await db.getConfig('group_id');
  const pairingCode = await db.getConfig('pairing_code');

  // Not paired — return early
  if (!groupId) {
    return {
      isPaired: false,
      groupId: null,
      pairingCode: null,
      deviceCount: 0,
      devices: [],
    };
  }

  const supabase = getSupabaseClient();
  const { data: devices } = await supabase
    .from('devices')
    .select('id, device_name, last_seen_at')
    .eq('group_id', groupId)
    .order('created_at', { ascending: true });

  const deviceList = (devices ?? []).map((d) => ({
    id: d.id as string,
    name: (d.device_name ?? 'Unknown Device') as string,
    lastSeen: d.last_seen_at as string,
  }));

  return {
    isPaired: true,
    groupId: groupId || null,
    pairingCode: pairingCode || null,
    deviceCount: deviceList.length,
    devices: deviceList,
  };
}
