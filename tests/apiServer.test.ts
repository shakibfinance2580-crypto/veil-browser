import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { VeilApiServer, type ApiHandlers } from '../src/main/apiServer';

const TOKEN = 'test-token-0123456789abcdef';

const calls: Array<{ fn: string; args: unknown[] }> = [];
const handlers: ApiHandlers = {
  listProfiles: async () => {
    calls.push({ fn: 'listProfiles', args: [] });
    return [{ id: 'p1', name: 'Main' }];
  },
  createProfile: async (body) => {
    calls.push({ fn: 'createProfile', args: [body] });
    return { id: 'p2', ...body };
  },
  startProfile: async (id, url) => {
    calls.push({ fn: 'startProfile', args: [id, url] });
    return { id, started: true, url: url ?? null };
  },
  stopProfile: async (id) => {
    calls.push({ fn: 'stopProfile', args: [id] });
    return { id, stopped: true };
  },
  getCookies: async (id) => {
    calls.push({ fn: 'getCookies', args: [id] });
    return [{ name: 'session', value: 'abc', domain: 'example.com' }];
  },
};

let server: VeilApiServer;
let base: string;

beforeAll(async () => {
  server = new VeilApiServer(handlers, () => TOKEN, { port: 0 });
  const result = await server.start();
  expect(result.ok).toBe(true);
  expect(result.port).toBeGreaterThan(0);
  base = `http://127.0.0.1:${result.port}`;
});

afterAll(async () => {
  await server.stop();
});

function authed(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
}

describe('VeilApiServer auth', () => {
  it('rejects requests without a token (401)', async () => {
    const res = await fetch(`${base}/api/v1/status`);
    expect(res.status).toBe(401);
    expect((await res.json()).ok).toBe(false);
  });

  it('rejects a wrong token (401)', async () => {
    const res = await fetch(`${base}/api/v1/status`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(res.status).toBe(401);
  });

  it('sends no CORS headers', async () => {
    const res = await authed('/api/v1/status');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('VeilApiServer endpoints', () => {
  it('GET /api/v1/status', async () => {
    const res = await authed('/api/v1/status');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.app).toBe('veil-browser');
    expect(body.data.enabled).toBe(true);
  });

  it('GET /api/v1/profile/list', async () => {
    const res = await authed('/api/v1/profile/list');
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([{ id: 'p1', name: 'Main' }]);
  });

  it('POST /api/v1/profile/create passes sanitized body to handler', async () => {
    const res = await authed('/api/v1/profile/create', {
      method: 'POST',
      body: JSON.stringify({ name: '  Shop 1  ', group: 'Ads' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ id: 'p2', name: 'Shop 1', group: 'Ads' });
  });

  it('POST /api/v1/profile/create without name is 400', async () => {
    const res = await authed('/api/v1/profile/create', {
      method: 'POST',
      body: JSON.stringify({ group: 'Ads' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/v1/profile/start with url', async () => {
    const res = await authed('/api/v1/profile/start', {
      method: 'POST',
      body: JSON.stringify({ id: 'p1', url: 'https://example.com/' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.started).toBe(true);
    expect(calls).toContainEqual({ fn: 'startProfile', args: ['p1', 'https://example.com/'] });
  });

  it('POST /api/v1/profile/start rejects non-http url (400)', async () => {
    const res = await authed('/api/v1/profile/start', {
      method: 'POST',
      body: JSON.stringify({ id: 'p1', url: 'javascript:alert(1)' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /api/v1/profile/stop', async () => {
    const res = await authed('/api/v1/profile/stop', {
      method: 'POST',
      body: JSON.stringify({ id: 'p1' }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ id: 'p1', stopped: true });
  });

  it('GET /api/v1/profile/:id/cookies', async () => {
    const res = await authed('/api/v1/profile/p1/cookies');
    expect(res.status).toBe(200);
    expect((await res.json()).data[0].name).toBe('session');
    expect(calls).toContainEqual({ fn: 'getCookies', args: ['p1'] });
  });
});

describe('VeilApiServer errors', () => {
  it('bad JSON is 400', async () => {
    const res = await authed('/api/v1/profile/create', { method: 'POST', body: '{not json' });
    expect(res.status).toBe(400);
  });

  it('unknown route is 404', async () => {
    const res = await authed('/api/v1/nope');
    expect(res.status).toBe(404);
    expect((await res.json()).ok).toBe(false);
  });

  it('wrong method is 405', async () => {
    const res = await authed('/api/v1/profile/list', { method: 'POST', body: '{}' });
    expect(res.status).toBe(405);
  });

  it('oversized body is 413', async () => {
    const res = await authed('/api/v1/profile/create', {
      method: 'POST',
      body: JSON.stringify({ name: 'x'.repeat(70 * 1024) }),
    });
    expect(res.status).toBe(413);
  });

  it('port in use is reported, not thrown', async () => {
    const port = server.status().port;
    const second = new VeilApiServer(handlers, () => TOKEN, { port });
    const result = await second.start();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/already in use/);
    await second.stop();
  });
});
