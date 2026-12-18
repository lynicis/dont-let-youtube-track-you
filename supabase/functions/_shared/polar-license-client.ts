interface PolarConfig {
  organizationId: string;
  environment: string | undefined;
  benefitId: string;
}

interface PolarKey {
  expires_at: string | null;
  limit_activations: number | null;
  activation?: { id: string } | null;
}

type KeyCheck = PolarKey | 'missing' | 'expired' | 'invalid';
type PolarValidation = 'expired' | 'invalid' | 'unavailable' | {
  status: 'active';
  expiresAt: string | null;
  instanceId: string | null;
};

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function getPolarApiOrigin(environment: string | undefined): string {
  if (!environment || environment === 'sandbox') return 'https://sandbox-api.polar.sh';
  if (environment === 'production') return 'https://api.polar.sh';
  throw new Error('Invalid Polar license environment.');
}

function requestKey(origin: string, action: 'validate' | 'activate' | 'deactivate', body: Record<string, string>) {
  return fetch(`${origin}/v1/customer-portal/license-keys/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Polar-Version': '2026-10' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
}

async function checkKey(origin: string, body: Record<string, string>): Promise<KeyCheck> {
  const response = await requestKey(origin, 'validate', body);
  if (response.status !== 200 && response.status !== 404) {
    throw new Error(`Polar license validation unavailable (${response.status}).`);
  }

  const result = await response.json().catch(() => null);
  if (response.status === 404) {
    if (result?.detail === 'Not found') return 'missing';
    if (result?.detail === 'License key has expired.') return 'expired';
    if (result?.detail === 'License key is no longer active.') return 'invalid';
  } else if (
    result?.status === 'granted'
    && result.organization_id === body.organization_id
    && typeof result.benefit_id === 'string'
    && (result.expires_at === null || (typeof result.expires_at === 'string' && Number.isFinite(Date.parse(result.expires_at))))
    && (result.limit_activations === null || (Number.isInteger(result.limit_activations) && result.limit_activations > 0))
  ) {
    return result.benefit_id === body.benefit_id ? result : 'invalid';
  }
  throw new Error('Unexpected Polar license validation response.');
}

export async function validatePolarLicense(
  key: string,
  instanceId: string | null,
  config: PolarConfig,
  activationLabel?: string,
): Promise<PolarValidation> {
  const origin = getPolarApiOrigin(config.environment);
  const body = { key, organization_id: config.organizationId };
  const scope = { ...body, benefit_id: config.benefitId };
  const probe = await checkKey(origin, scope);
  if (typeof probe === 'string') return probe === 'missing' ? 'invalid' : probe;
  if (probe.limit_activations === null) return { status: 'active', expiresAt: probe.expires_at, instanceId: null };

  const activationId = instanceId?.toLowerCase();
  if (activationId && UUID_V4.test(activationId)) {
    try {
      const checked = await checkKey(origin, { ...scope, activation_id: activationId });
      if (typeof checked !== 'string') {
        if (checked.activation?.id !== activationId) return 'unavailable';
        return { status: 'active', expiresAt: checked.expires_at, instanceId: activationId };
      }
      if (checked !== 'missing') return checked;
    } catch {
      // The probe confirmed ownership even if the activation check was unavailable.
      return 'unavailable';
    }
  }

  if (!activationLabel) return 'invalid';
  const response = await requestKey(origin, 'activate', { ...body, label: activationLabel });
  if (response.status === 403 || response.status === 404) return 'invalid';
  if (response.status !== 200) throw new Error(`Polar license activation unavailable (${response.status}).`);
  const activation = await response.json();
  if (typeof activation?.id !== 'string' || !UUID_V4.test(activation.id)
    || activation.license_key?.organization_id !== config.organizationId
    || activation.license_key?.benefit_id !== config.benefitId
    || activation.license_key?.status !== 'granted') {
    throw new Error('Unexpected Polar license activation response.');
  }
  return { status: 'active', expiresAt: probe.expires_at, instanceId: activation.id.toLowerCase() };
}

export async function deactivatePolarLicense(key: string, instanceId: string, config: PolarConfig): Promise<void> {
  if (!UUID_V4.test(instanceId)) throw new Error('Invalid Polar activation ID.');
  const response = await requestKey(getPolarApiOrigin(config.environment), 'deactivate', {
    key, organization_id: config.organizationId, activation_id: instanceId,
  });
  if (response.status === 204) return;
  if (response.status === 404 && (await response.json().catch(() => null))?.error === 'ResourceNotFound') return;
  throw new Error(`Polar license deactivation failed (${response.status}).`);
}
