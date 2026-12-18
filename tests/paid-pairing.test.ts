import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { handleJoinProSync } from '../supabase/functions/join-pro-sync/handler';

const env: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  POLAR_ENVIRONMENT: 'sandbox',
  POLAR_ORGANIZATION_ID: 'test-org',
  POLAR_YEARLY_BENEFIT_ID: 'test-benefit',
};
const input = {
  p_code: 'ABC234',
  p_device_id: '00000000-0000-4000-8000-000000000011',
  p_device_name: 'Test browser',
  p_previous_code: 'DEF567',
  p_device_secret: '00000000-0000-4000-8000-000000000022',
  key: 'test-license',
};
const validateUrl = 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/validate';
const joinUrl = 'https://db.example.test/rest/v1/rpc/join_sync_group_verified';

afterEach(() => mock.restore());

async function join(payload: Partial<typeof input> = input) {
  return handleJoinProSync(new Request('https://db.example.test/functions/v1/join-pro-sync', {
    method: 'POST', body: JSON.stringify(payload),
  }), (key) => env[key]);
}

function respond(...replies: Response[]) {
  const calls: { url: string; headers: Headers; body: unknown }[] = [];
  const fetchStub = async (...[url, init]: Parameters<typeof fetch>) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected request');
    return reply;
  };
  spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetchStub, { preconnect: fetch.preconnect }));
  return calls;
}

test('verifies the scoped Polar key before a paid join and never sends the key to the database', async () => {
  const calls = respond(Response.json({
    status: 'granted', organization_id: 'test-org', benefit_id: 'test-benefit',
    expires_at: null, limit_activations: null,
  }), Response.json({ ok: true, group_id: 'test-group' }));

  expect(await (await join()).json()).toEqual({ ok: true, group_id: 'test-group' });
  expect(calls.map(({ url }) => url)).toEqual([validateUrl, joinUrl]);
  expect(calls[0]?.headers.get('Authorization')).toBeNull();
  expect(calls[0]?.body).toEqual({ key: 'test-license', organization_id: 'test-org', benefit_id: 'test-benefit' });
  expect(calls[1]?.headers.get('Authorization')).toBe('Bearer test-service-key');
  expect(calls[1]?.body).toEqual({
    p_code: 'ABC234', p_device_id: input.p_device_id, p_device_name: 'Test browser',
    p_previous_code: 'DEF567', p_device_secret: input.p_device_secret, p_has_license: true,
  });
});

test('returns registration conflicts as data to the client retry path', async () => {
  const conflict = { ok: false, error: 'device_already_registered' };
  respond(Response.json({
    status: 'granted', organization_id: 'test-org', benefit_id: 'test-benefit',
    expires_at: null, limit_activations: null,
  }), Response.json(conflict));

  const result = await join();
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual(conflict);
});

test('rejects a malformed device proof before contacting Polar or the database', async () => {
  const calls = respond();
  expect((await join({ ...input, p_device_secret: 'bad-proof' })).status).toBe(400);
  expect(calls).toHaveLength(0);
});

test.each([404, 503])('does not attempt a paid join when Polar returns %s', async (status) => {
  const calls = respond(Response.json({ detail: 'Not found' }, { status }));
  const result = await join();
  expect(result.status).toBe(status === 404 ? 200 : 503);
  expect(await result.json()).toEqual(status === 404 ? { ok: false, error: 'device_limit' } : { ok: false });
  expect(calls.map(({ url }) => url)).toEqual([validateUrl]);
});
