import { validatePolarLicense } from '../_shared/polar-license-client.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z2-9]{6}$/i;

export async function handleJoinProSync(req: Request, env: (name: string) => string | undefined): Promise<Response> {
  if (req.method !== 'POST') return Response.json({ ok: false }, { status: 405 });

  const input = await req.json().catch(() => null);
  if (typeof input?.p_code !== 'string' || !CODE.test(input.p_code)
    || typeof input.p_device_id !== 'string' || !UUID.test(input.p_device_id)
    || typeof input.p_device_name !== 'string' || input.p_device_name.length > 100
    || (input.p_previous_code != null && (typeof input.p_previous_code !== 'string' || !CODE.test(input.p_previous_code)))
    || (input.p_device_secret != null && (typeof input.p_device_secret !== 'string' || !UUID.test(input.p_device_secret)))
    || typeof input.key !== 'string' || !input.key.trim() || input.key.length > 250
    || (input.instance_id != null && (typeof input.instance_id !== 'string' || !UUID.test(input.instance_id)))) {
    return Response.json({ ok: false }, { status: 400 });
  }

  const organizationId = env('POLAR_ORGANIZATION_ID');
  const benefitId = env('POLAR_YEARLY_BENEFIT_ID');
  const supabaseUrl = env('SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const unavailable = () => Response.json({ ok: false }, { status: 503 });
  if (!organizationId || !benefitId || !supabaseUrl || !serviceKey) return unavailable();

  try {
    const license = await validatePolarLicense(input.key, input.instance_id ?? null, {
      organizationId,
      benefitId,
      environment: env('POLAR_ENVIRONMENT') ?? 'production',
    });
    if (license === 'unavailable') return unavailable();
    if (typeof license !== 'object') return Response.json({ ok: false, error: 'device_limit' });

    const result = await fetch(`${supabaseUrl}/rest/v1/rpc/join_sync_group_verified`, {
      method: 'POST',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_code: input.p_code,
        p_device_id: input.p_device_id,
        p_device_name: input.p_device_name,
        p_previous_code: input.p_previous_code ?? null,
        p_device_secret: input.p_device_secret,
        p_has_license: true,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return result.ok ? Response.json(await result.json()) : unavailable();
  } catch {
    return unavailable();
  }
}
