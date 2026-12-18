import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import * as db from '../lib/db/client';
import { activateKey, deactivateKey, getCheckoutUrl, revalidateKey } from '../lib/licensing/license-manager';

const KEY = 'test-license';
const ORGANIZATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const YEARLY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INSTANCE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CACHED_AT = '2026-12-01T00:00:00.000Z';
const POLAR = 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/validate';
const POLAR_ACTIVATE = 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/activate';
const POLAR_DEACTIVATE = 'https://sandbox-api.polar.sh/v1/customer-portal/license-keys/deactivate';
const CHECKOUT = 'https://sandbox-api.polar.sh/v1/checkout-links/polar_cl_test/redirect';
const ENV = {
  POLAR_PUBLIC_ORGANIZATION_ID: ORGANIZATION,
  POLAR_PUBLIC_ENVIRONMENT: 'sandbox',
  POLAR_PUBLIC_YEARLY_BENEFIT_ID: YEARLY,
  POLAR_PUBLIC_CHECKOUT_URL: CHECKOUT,
};
const originalEnv = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]));
const config = new Map<string, string>();
const requests: { url: string; init?: RequestInit }[] = [];

beforeEach(() => {
  Object.assign(process.env, ENV);
  config.clear();
  config.set('license_key', KEY);
  config.set('license_instance_id', INSTANCE);
  config.set('license_status', 'active');
  config.set('license_validated_at', CACHED_AT);
  requests.length = 0;
  spyOn(db, 'getConfig').mockImplementation(async (key) => config.get(key) ?? null);
  spyOn(db, 'setConfigs').mockImplementation(async (entries) => {
    for (const [key, value] of Object.entries(entries)) config.set(key, value);
  });
  spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function respond(...replies: (Response | Error)[]) {
  const fetchStub = async (...[url, init]: Parameters<typeof fetch>) => {
    requests.push({ url: String(url), init });
    const reply = replies.shift();
    if (!reply) throw new Error('Unexpected request in test');
    if (reply instanceof Error) throw reply;
    return reply;
  };
  spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetchStub, { preconnect: fetch.preconnect }));
}

function granted(overrides: Record<string, unknown> = {}): Response {
  return Response.json({
    status: 'granted', organization_id: ORGANIZATION, benefit_id: YEARLY,
    expires_at: null, limit_activations: null, ...overrides,
  });
}

function notFound(detail = 'Not found'): Response {
  return Response.json({ detail }, { status: 404 });
}

function urls() {
  return requests.map(({ url }) => url);
}

describe('Polar checkout', () => {
  test('opens the configured hosted checkout for this environment', () => {
    expect(getCheckoutUrl()).toBe(CHECKOUT);
  });

  test.each(['', 'https://api.polar.sh/v1/checkout-links/polar_cl_test/redirect', 'https://example.com/'])(
    'does not open an unconfigured, wrong-environment, or non-Polar URL: %s',
    (url) => {
      process.env.POLAR_PUBLIC_CHECKOUT_URL = url;
      expect(() => getCheckoutUrl()).toThrow();
    },
  );
});

describe('Polar license activation', () => {
  test('unlocks Pro with a new unlimited Polar key without allocating an activation', async () => {
    config.delete('license_instance_id');
    respond(granted());
    expect(await activateKey('new-yearly-key')).toMatchObject({
      status: 'active', key: 'new-yearly-key', instanceId: null,
    });
    expect(config.get('license_instance_id')).toBe('');
    expect(urls()).toEqual([POLAR]);
  });

  test('allocates and later frees a slot for a limited Polar key', async () => {
    config.delete('license_instance_id');
    config.set('device_id', 'test-device');
    const licenseKey = {
      status: 'granted', organization_id: ORGANIZATION, benefit_id: YEARLY,
      expires_at: null, limit_activations: 3,
    };
    respond(
      granted({ limit_activations: 3 }),
      Response.json({ id: INSTANCE, license_key: licenseKey }),
      new Response(null, { status: 204 }),
    );

    expect(await activateKey('limited-key')).toMatchObject({ status: 'active', instanceId: INSTANCE });
    expect(config.get('license_instance_id')).toBe(INSTANCE);
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
      key: 'limited-key', organization_id: ORGANIZATION, label: 'device-test-device',
    });
    await deactivateKey();
    expect(config.get('license_status')).toBe('free');
    expect(urls()).toEqual([POLAR, POLAR_ACTIVATE, POLAR_DEACTIVATE]);
    expect(JSON.parse(String(requests[2]?.init?.body))).toEqual({
      key: 'limited-key', organization_id: ORGANIZATION, activation_id: INSTANCE,
    });
  });

  test('does not save a limited key if activation returns a grant for another benefit', async () => {
    config.delete('license_instance_id');
    respond(granted({ limit_activations: 3 }), Response.json({
      id: INSTANCE,
      license_key: { status: 'granted', organization_id: ORGANIZATION, benefit_id: 'unrelated' },
    }));
    await expect(activateKey('limited-key')).rejects.toThrow();
    expect(config.get('license_key')).toBe(KEY);
    expect(urls()).toEqual([POLAR, POLAR_ACTIVATE]);
  });

  test.each([
    ['revoked', () => notFound('License key is no longer active.')],
    ['unavailable', () => new Response(null, { status: 503 })],
    ['unknown', () => notFound()],
  ] as const)('leaves saved access alone when the new key is %s', async (_reason, reply) => {
    config.delete('license_instance_id');
    respond(reply());
    await expect(activateKey('replacement-key')).rejects.toThrow();
    expect(config.get('license_key')).toBe(KEY);
    expect(config.get('license_validated_at')).toBe(CACHED_AT);
    expect(urls()).toEqual([POLAR]);
  });

  test('retains an old activation until deactivation succeeds or Polar confirms it is gone', async () => {
    respond(new Response(null, { status: 503 }), Response.json({ error: 'ResourceNotFound' }, { status: 404 }), granted());
    await expect(deactivateKey()).rejects.toThrow('503');
    await expect(activateKey('different-key')).rejects.toThrow('Deactivate');
    expect(config.get('license_key')).toBe(KEY);
    expect(config.get('license_instance_id')).toBe(INSTANCE);
    expect(urls()).toEqual([POLAR_DEACTIVATE]);

    await deactivateKey();
    expect(await activateKey('different-key')).toMatchObject({ key: 'different-key', status: 'active' });
    expect(urls()).toEqual([POLAR_DEACTIVATE, POLAR_DEACTIVATE, POLAR]);
  });
});

describe('Polar license revalidation', () => {
  test('an in-flight revalidation cannot overwrite a new activation of the same key', async () => {
    const start = Promise.withResolvers<void>();
    const release = Promise.withResolvers<Response>();
    const nextId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const terms = {
      status: 'granted', organization_id: ORGANIZATION, benefit_id: YEARLY,
      expires_at: null, limit_activations: 3,
    };
    const fetchStub = async (...[url, init]: Parameters<typeof fetch>) => {
      requests.push({ url: String(url), init });
      if (requests.length === 2) {
        start.resolve();
        return release.promise;
      }
      if (url === POLAR_DEACTIVATE) return new Response(null, { status: 204 });
      if (url === POLAR_ACTIVATE) return Response.json({ id: nextId, license_key: terms });
      return Response.json(terms);
    };
    spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetchStub, { preconnect: fetch.preconnect }));

    const validation = revalidateKey();
    await start.promise;
    const removal = deactivateKey();
    const activation = activateKey(KEY);
    await Promise.resolve();
    expect(urls()).toEqual([POLAR, POLAR]);
    release.resolve(Response.json({ ...terms, activation: { id: INSTANCE } }));
    await validation;
    await removal;
    expect(await activation).toMatchObject({ instanceId: nextId });
    expect(config.get('license_instance_id')).toBe(nextId);
    expect(urls()).toEqual([POLAR, POLAR, POLAR_DEACTIVATE, POLAR, POLAR_ACTIVATE]);
  });
  test('validates an unlimited key scoped to the Yearly benefit, without an activation or token', async () => {
    respond(granted());
    expect(await revalidateKey()).toMatchObject({ status: 'active', expiresAt: null });
    expect(config.get('license_instance_id')).toBe('');
    expect(urls()).toEqual([POLAR]);
    const init = requests[0]?.init;
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(JSON.parse(String(init?.body))).toEqual({ key: KEY, organization_id: ORGANIZATION, benefit_id: YEARLY });
  });

  test('reuses the saved Polar activation ID for a limited key', async () => {
    respond(granted({ limit_activations: 3 }), granted({ limit_activations: 3, activation: { id: INSTANCE } }));
    expect((await revalidateKey()).status).toBe('active');
    expect(config.get('license_instance_id')).toBe(INSTANCE);
    expect(urls()).toEqual([POLAR, POLAR]);
    expect(JSON.parse(String(requests[1]?.init?.body))).toEqual({
      key: KEY, organization_id: ORGANIZATION, benefit_id: YEARLY, activation_id: INSTANCE,
    });
  });

  test.each([
    ['License key is no longer active.', 'invalid'],
    ['License key has expired.', 'expired'],
  ] as const)('updates access for %s', async (detail, status) => {
    respond(notFound(detail));
    expect((await revalidateKey()).status).toBe(status);
    expect(urls()).toEqual([POLAR]);
  });

  test('rejects an unknown key without calling another provider', async () => {
    respond(notFound());
    expect((await revalidateKey()).status).toBe('invalid');
    expect(urls()).toEqual([POLAR]);
  });

  test('rejects a limited key whose saved activation is missing', async () => {
    respond(granted({ limit_activations: 3 }), notFound());
    expect((await revalidateKey()).status).toBe('invalid');
    expect(urls()).toEqual([POLAR, POLAR]);
  });

  test('never sends a non-UUID activation ID to Polar', async () => {
    config.set('license_instance_id', 'not-a-uuid');
    respond(granted({ limit_activations: 3 }));
    expect((await revalidateKey()).status).toBe('invalid');
    expect(urls()).toEqual([POLAR]);
  });

  test('does not accept a key for another Polar benefit', async () => {
    respond(granted({ benefit_id: 'unrelated' }));
    expect((await revalidateKey()).status).toBe('invalid');
    expect(urls()).toEqual([POLAR]);
  });

  test('keeps the cached result if the activation check times out', async () => {
    respond(granted({ limit_activations: 3 }), new Error('timeout'));
    expect(await revalidateKey()).toMatchObject({ status: 'active', validatedAt: CACHED_AT });
    expect(urls()).toEqual([POLAR, POLAR]);
  });

  test.each([
    ['network failure', () => new Error('offline')],
    ['rate limit', () => new Response(null, { status: 429 })],
    ['server error', () => new Response(null, { status: 503 })],
    ['unrecognized 404', () => notFound('Unexpected detail')],
    ['malformed 404', () => new Response('not JSON', { status: 404 })],
    ['malformed 200', () => Response.json({ status: 'granted' })],
  ] as const)('preserves cached status and timestamp on %s', async (_name, reply) => {
    respond(reply());
    expect(await revalidateKey()).toMatchObject({ status: 'active', validatedAt: CACHED_AT });
    expect(config.get('license_validated_at')).toBe(CACHED_AT);
    expect(urls()).toEqual([POLAR]);
  });

  test('does not refresh cached access when a scoped success lacks the requested activation', async () => {
    respond(granted({ limit_activations: 3 }), granted({ limit_activations: 3 }));
    expect(await revalidateKey()).toMatchObject({ status: 'active', validatedAt: CACHED_AT });
    expect(urls()).toEqual([POLAR, POLAR]);
  });

  test.each(['POLAR_PUBLIC_ORGANIZATION_ID', 'POLAR_PUBLIC_YEARLY_BENEFIT_ID'] as const)(
    'makes no licensing requests when %s is missing',
    async (field) => {
      delete process.env[field];
      respond();
      await expect(activateKey(KEY)).rejects.toThrow();
      expect(await revalidateKey()).toMatchObject({ status: 'active', validatedAt: CACHED_AT });
      expect(urls()).toEqual([]);
    },
  );
});
