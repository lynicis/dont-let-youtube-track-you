/**
 * License manager — business logic for Pro Sync licensing.
 *
 * Stores license state in local device_config (key-value).
 * Validates Pro Sync licenses against Polar.
 */

import * as db from '../db/client';
import { deactivatePolarLicense, getPolarApiOrigin, validatePolarLicense } from '../../supabase/functions/_shared/polar-license-client';
import type { LicenseState, LicenseStatus } from './types';
import { FREE_DEVICE_LIMIT, LICENSE_VALIDATE_INTERVAL_MS } from './types';

// Config keys
const KEY_LICENSE_KEY = 'license_key';
const KEY_INSTANCE_ID = 'license_instance_id';
const KEY_LICENSE_STATUS = 'license_status';
const KEY_VALIDATED_AT = 'license_validated_at';
const KEY_EXPIRES_AT = 'license_expires_at';

/**
 * Read the full license state from local storage.
 */
export async function getLicenseState(): Promise<LicenseState> {
  const [key, instanceId, status, validatedAt, expiresAt] =
    await Promise.all([
      db.getConfig(KEY_LICENSE_KEY),
      db.getConfig(KEY_INSTANCE_ID),
      db.getConfig(KEY_LICENSE_STATUS),
      db.getConfig(KEY_VALIDATED_AT),
      db.getConfig(KEY_EXPIRES_AT),
    ]);

  return {
    status: (status as LicenseStatus) || 'free',
    key: key || null,
    instanceId: instanceId || null,
    expiresAt: expiresAt || null,
    validatedAt: validatedAt || null,
  };
}

function getPolarConfig() {
  const organizationId = import.meta.env.POLAR_PUBLIC_ORGANIZATION_ID;
  const benefitId = import.meta.env.POLAR_PUBLIC_YEARLY_BENEFIT_ID;
  if (!organizationId || !benefitId) return null;
  return { organizationId, benefitId, environment: import.meta.env.POLAR_PUBLIC_ENVIRONMENT };
}

/**
 * Activate a license key for this extension instance.
 * Stores the result locally on success.
 */
export async function activateKey(licenseKey: string): Promise<LicenseState> {
  if (typeof licenseKey !== 'string' || !licenseKey.trim()) {
    throw new Error('Please enter a license key.');
  }
  licenseKey = licenseKey.trim();

  const config = getPolarConfig();
  if (!config) throw new Error('Polar licensing is not configured.');
  const [deviceId, previousKey, previousInstance] = await Promise.all([
    db.getConfig('device_id'),
    db.getConfig(KEY_LICENSE_KEY),
    db.getConfig(KEY_INSTANCE_ID),
  ]);
  const polar = await validatePolarLicense(
    licenseKey, previousKey === licenseKey ? previousInstance : null, config, `device-${deviceId ?? 'unknown'}`,
  );
  if (typeof polar !== 'object') {
    if (polar === 'expired') throw new Error('This license key has expired.');
    if (polar === 'unavailable') throw new Error('Polar license validation is unavailable. Try again later.');
    throw new Error('This license key could not be activated.');
  }

  const { status, instanceId, expiresAt } = polar;
  const validatedAt = new Date().toISOString();
  await Promise.all([
    db.setConfig(KEY_LICENSE_KEY, licenseKey),
    db.setConfig(KEY_INSTANCE_ID, instanceId ?? ''),
    db.setConfig(KEY_LICENSE_STATUS, status),
    db.setConfig(KEY_VALIDATED_AT, validatedAt),
    db.setConfig(KEY_EXPIRES_AT, expiresAt ?? ''),
  ]);

  return { status, key: licenseKey, instanceId, expiresAt, validatedAt };
}

/**
 * Re-validate the stored license key.
 * Call periodically (every 24h) or on-demand.
 * Updates local status accordingly.
 */
export async function revalidateKey(): Promise<LicenseState> {
  const state = await getLicenseState();

  const config = getPolarConfig();
  if (!state.key || !config) return state;

  try {
    const polar = await validatePolarLicense(state.key, state.instanceId, config);
    if (await db.getConfig(KEY_LICENSE_KEY) !== state.key) return getLicenseState();
    if (polar === 'unavailable') return state;

    const { status, expiresAt, instanceId } = typeof polar === 'object' ? polar : { ...state, status: polar };
    const validatedAt = new Date().toISOString();
    await Promise.all([
      db.setConfig(KEY_LICENSE_STATUS, status),
      db.setConfig(KEY_VALIDATED_AT, validatedAt),
      db.setConfig(KEY_EXPIRES_AT, expiresAt ?? ''),
      db.setConfig(KEY_INSTANCE_ID, instanceId ?? ''),
    ]);

    return { ...state, status, validatedAt, expiresAt, instanceId };
  } catch {
    console.error('[license] revalidation unavailable');
    return state;
  }
}

/**
 * Deactivate the current license and reset to free tier.
 */
export async function deactivateKey(): Promise<void> {
  const state = await getLicenseState();

  const config = getPolarConfig();
  if (state.key && state.instanceId && config) {
    try {
      await deactivatePolarLicense(state.key, state.instanceId, config);
    } catch (err) {
      console.error('[license] deactivation API call failed:', err);
      // Continue clearing locally even if API fails
    }
  }

  await Promise.all([
    db.setConfig(KEY_LICENSE_KEY, ''),
    db.setConfig(KEY_INSTANCE_ID, ''),
    db.setConfig(KEY_LICENSE_STATUS, 'free'),
    db.setConfig(KEY_VALIDATED_AT, ''),
    db.setConfig(KEY_EXPIRES_AT, ''),
  ]);
}

/**
 * Check if the license needs periodic re-validation.
 * Returns true if last validation was > 24h ago.
 */
export async function needsRevalidation(): Promise<boolean> {
  const state = await getLicenseState();
  if (state.status === 'free' || !state.key) return false;
  if (!state.validatedAt) return true;

  const lastValidated = new Date(state.validatedAt).getTime();
  return Date.now() - lastValidated > LICENSE_VALIDATE_INTERVAL_MS;
}

/**
 * Check if an upgrade is needed based on device count.
 * Returns true if deviceCount >= FREE_DEVICE_LIMIT and no active license.
 */
export function isUpgradeRequired(
  deviceCount: number,
  licenseStatus: LicenseStatus,
): boolean {
  if (licenseStatus === 'active') return false;
  return deviceCount >= FREE_DEVICE_LIMIT;
}

export function getCheckoutUrl(): string {
  const checkout = import.meta.env.POLAR_PUBLIC_CHECKOUT_URL;
  const config = getPolarConfig();
  if (checkout && config) {
    const url = new URL(checkout);
    if (url.origin === getPolarApiOrigin(config.environment) && !url.username && !url.password
      && /^\/v1\/checkout-links\/[^/]+\/redirect$/.test(url.pathname)) return url.href;
  }
  throw new Error('Polar checkout is not configured.');
}
