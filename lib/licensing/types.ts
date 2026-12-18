/** License validation status. */
export type LicenseStatus = 'free' | 'active' | 'expired' | 'invalid';

/** Full license state stored locally and returned to popup. */
export interface LicenseState {
  status: LicenseStatus;
  key: string | null;
  instanceId: string | null;
  expiresAt: string | null;
  validatedAt: string | null;
}

/** Maximum number of devices allowed in free tier. */
export const FREE_DEVICE_LIMIT = 3;

/** How often to re-validate the license (24 hours). */
export const LICENSE_VALIDATE_INTERVAL_MS = 86_400_000;
