// Cross-module integration tests: license + profile store limits, proxy
// fail-closed policy, per-profile partition isolation, tracker/cookie
// decisions combined, and address-bar input normalization into search.
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';

import { canCreateProfile, verifyLicense, FREE_MAX, PREMIUM_MAX } from '../src/core/license';
import { createProfileRecord, partitionForProfile } from '../src/core/store';
import {
  buildProxyRules,
  validateProxy,
  resolveEffectiveProxy,
  FAIL_CLOSED_PROXY_RULES,
} from '../src/core/proxy';
import { isTrackerUrl, shouldBlockThirdPartyCookie } from '../src/core/privacy';
import { normalizeInput, isThirdParty } from '../src/core/url';
import { DEFAULT_PRIVACY, DEFAULT_PROXY, type ProxyConfig } from '../src/shared/types';

const NOW = 1_800_000_000_000;

function mintLicense(exp = NOW + 86_400_000): { token: string; publicKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const payload = { email: 'user@example.com', tier: 'premium', iat: NOW - 1000, exp, jti: 'test-1' };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = sign(null, Buffer.from(payloadB64, 'utf8'), privateKey).toString('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

describe('profile limits: license entitlement drives store capacity', () => {
  it('free tier (no/invalid license) allows exactly 2 profiles', () => {
    const free = verifyLicense('not-a-license', undefined, NOW);
    expect(free.tier).toBe('free');
    expect(free.maxProfiles).toBe(FREE_MAX);
    const profiles = [createProfileRecord('A', '●', '#111111', 'p-a', NOW)];
    expect(canCreateProfile(profiles.length, free).ok).toBe(true);
    profiles.push(createProfileRecord('B', '●', '#222222', 'p-b', NOW));
    const third = canCreateProfile(profiles.length, free);
    expect(third.ok).toBe(false);
    expect(third.error).toMatch(/Free plan/);
  });

  it('valid signed premium license raises the limit to 10, then blocks', () => {
    const { token, publicKeyPem } = mintLicense();
    const premium = verifyLicense(token, publicKeyPem, NOW);
    expect(premium).toMatchObject({ tier: 'premium', valid: true, maxProfiles: PREMIUM_MAX });
    expect(canCreateProfile(2, premium).ok).toBe(true);
    expect(canCreateProfile(9, premium).ok).toBe(true);
    expect(canCreateProfile(10, premium).ok).toBe(false);
  });

  it('expired premium license falls back to the free limit', () => {
    const { token, publicKeyPem } = mintLicense(NOW - 1);
    const expired = verifyLicense(token, publicKeyPem, NOW);
    expect(expired.valid).toBe(false);
    expect(canCreateProfile(2, expired).ok).toBe(false);
  });

  it('a forged premium payload (wrong key) does not raise the limit', () => {
    const { token } = mintLicense();
    const { publicKeyPem: otherKey } = mintLicense();
    const forged = verifyLicense(token, otherKey, NOW);
    expect(forged.tier).toBe('free');
    expect(canCreateProfile(2, forged).ok).toBe(false);
  });
});

describe('profile isolation: partition naming', () => {
  it('each profile gets a unique persistent partition', () => {
    const a = createProfileRecord('Work', '●', '#111111', 'work-1', NOW);
    const b = createProfileRecord('Personal', '●', '#222222', 'personal-1', NOW);
    const pa = partitionForProfile(a.id);
    const pb = partitionForProfile(b.id);
    expect(pa).toBe('persist:veil-work-1');
    expect(pb).toBe('persist:veil-personal-1');
    expect(pa).not.toBe(pb);
    // Stable across calls so cookies/cache survive restarts for that profile.
    expect(partitionForProfile(a.id)).toBe(pa);
  });

  it('rejects ids that could escape into another partition namespace', () => {
    expect(() => partitionForProfile('../evil')).toThrow();
    expect(() => partitionForProfile('a/b')).toThrow();
    expect(() => partitionForProfile('')).toThrow();
  });

  it('new profiles start with independent privacy/proxy objects', () => {
    const a = createProfileRecord('A', '●', '#111111', 'p-a', NOW);
    const b = createProfileRecord('B', '●', '#222222', 'p-b', NOW);
    a.privacy.userAgent = 'Custom UA';
    a.proxy.host = 'proxy.example.com';
    expect(b.privacy.userAgent).not.toBe('Custom UA');
    expect(b.proxy.host).not.toBe('proxy.example.com');
  });
});

describe('proxy fail-closed matrix', () => {
  const socks: ProxyConfig = { ...DEFAULT_PROXY, type: 'socks5', host: '127.0.0.1', port: 1080, proxyOnly: true };

  it('reachable proxy is used', () => {
    const eff = resolveEffectiveProxy(socks, true);
    expect(eff.blocked).toBe(false);
    expect(eff.rules).toBe(buildProxyRules(socks));
    expect(eff.rules).toContain('socks5://127.0.0.1:1080');
  });

  it('unreachable proxy + proxyOnly blocks (never direct)', () => {
    const eff = resolveEffectiveProxy(socks, false);
    expect(eff.blocked).toBe(true);
    expect(eff.rules).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(eff.rules).not.toBe('');
  });

  it('unverified proxy + proxyOnly blocks until verified', () => {
    const eff = resolveEffectiveProxy(socks, null);
    expect(eff.blocked).toBe(true);
    expect(eff.rules).toBe(FAIL_CLOSED_PROXY_RULES);
  });

  it('proxyOnly with no proxy configured blocks', () => {
    const eff = resolveEffectiveProxy({ ...DEFAULT_PROXY, type: 'none', proxyOnly: true }, null);
    expect(eff.blocked).toBe(true);
    expect(eff.rules).toBe(FAIL_CLOSED_PROXY_RULES);
  });

  it('invalid proxy config + proxyOnly blocks; rules never format to direct', () => {
    const bad: ProxyConfig = { ...DEFAULT_PROXY, type: 'http', host: '', port: 0, proxyOnly: true };
    expect(validateProxy(bad)).not.toBeNull();
    expect(buildProxyRules(bad)).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(resolveEffectiveProxy(bad, true).blocked).toBe(true);
  });

  it('without proxyOnly, unreachable proxy may fall back only by user choice', () => {
    const eff = resolveEffectiveProxy({ ...socks, proxyOnly: false }, false);
    expect(eff.blocked).toBe(false);
    expect(eff.rules).toBe('');
    expect(eff.reason.length).toBeGreaterThan(0);
  });

  it('no proxy and no proxyOnly is plain direct', () => {
    const eff = resolveEffectiveProxy({ ...DEFAULT_PROXY }, null);
    expect(eff).toMatchObject({ blocked: false, rules: '' });
  });
});

describe('tracking protection + third-party cookie decision combo', () => {
  const page = 'https://news.example.com/article';

  it('known tracker on a third-party origin is both a tracker and cookie-blocked', () => {
    const req = 'https://www.google-analytics.com/g/collect';
    expect(isTrackerUrl(req)).toBe(true);
    expect(isThirdParty(req, page)).toBe(true);
    expect(shouldBlockThirdPartyCookie(req, page, DEFAULT_PRIVACY)).toBe(true);
  });

  it('first-party request is neither tracker-blocked nor cookie-blocked', () => {
    const req = 'https://news.example.com/api/data';
    expect(isTrackerUrl(req)).toBe(false);
    expect(shouldBlockThirdPartyCookie(req, page, DEFAULT_PRIVACY)).toBe(false);
  });

  it('disabling third-party cookie blocking lets the cookie through (tracker still flagged)', () => {
    const req = 'https://www.google-analytics.com/g/collect';
    const cfg = { ...DEFAULT_PRIVACY, blockThirdPartyCookies: false };
    expect(isTrackerUrl(req)).toBe(true);
    expect(shouldBlockThirdPartyCookie(req, page, cfg)).toBe(false);
  });
});

describe('address bar input normalization into search', () => {
  it('plain words become a search URL', () => {
    const url = normalizeInput('privacy browser profiles');
    expect(url).toMatch(/^https:\/\/duckduckgo\.com\/\?q=/);
    expect(url).toContain(encodeURIComponent('privacy browser profiles'));
  });

  it('bare domains become https URLs, not searches', () => {
    expect(normalizeInput('example.com')).toBe('https://example.com/');
    expect(normalizeInput('example.com/path?q=1')).toBe('https://example.com/path?q=1');
  });

  it('explicit schemes and localhost are preserved sensibly', () => {
    expect(normalizeInput('http://example.com')).toBe('http://example.com/');
    expect(normalizeInput('localhost:3000')).toBe('http://localhost:3000/');
    expect(normalizeInput('')).toBe('about:blank');
  });
});

/* ---- Audit regressions: managers (session / profile store / downloads) ---- */
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { DownloadManager, sanitizeFilename, uniqueSavePath } from '../src/main/downloadManager';
import { ProfileStore } from '../src/main/profileStore';
import {
  applyPrivacyToSession,
  applyProxyToSession,
  forgetProfileSession,
  testProxyConnection,
} from '../src/main/sessionManager';
import { DEFAULT_PRIVACY, DEFAULT_PROXY, type Profile } from '../src/shared/types';

function mockProfile(patch: Partial<Profile> = {}): Profile {
  return {
    id: 'prof-1', name: 'P', icon: '●', color: '#6d5df6', createdAt: 1,
    privacy: { ...DEFAULT_PRIVACY }, proxy: { ...DEFAULT_PROXY }, ...patch,
  };
}

function mockSession() {
  const handlers: Record<string, (d: never, cb: (r: object) => void) => void> = {};
  const sess = {
    handlers,
    proxyConfigs: [] as object[],
    failSetProxyTimes: 0,
    getUserAgent: () => 'MockUA/1.0',
    setUserAgent: () => undefined,
    setPermissionRequestHandler: () => undefined,
    setPermissionCheckHandler: () => undefined,
    webRequest: {
      onBeforeRequest: (fn: never) => { handlers.before = fn; },
      onBeforeSendHeaders: (fn: never) => { handlers.send = fn; },
      onHeadersReceived: (fn: never) => { handlers.received = fn; },
    },
    setProxy: async (cfg: object) => {
      if (sess.failSetProxyTimes > 0) { sess.failSetProxyTimes--; throw new Error('setProxy failed'); }
      sess.proxyConfigs.push(cfg);
    },
  };
  return sess;
}

describe('audit regressions — downloadManager', () => {
  it('sanitizes Windows reserved names, trailing dots, and over-long names', () => {
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFilename('nul')).toBe('_nul');
    expect(sanitizeFilename('report.pdf...')).toBe('report.pdf');
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    const long = sanitizeFilename(`${'x'.repeat(300)}.zip`);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith('.zip')).toBe(true);
  });
  it('uniqueSavePath increments on collision', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-dl-'));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    expect(path.basename(uniqueSavePath(dir, 'a.txt'))).toBe('a (1).txt');
  });
  it('restore drops malformed entries, caps history, forgetProfile removes only that profile', () => {
    const dm = new DownloadManager(() => undefined);
    const mk = (i: number, profileId: string) => ({
      id: `d${i}`, profileId, filename: 'f.bin', url: 'https://x/f',
      savePath: '/tmp/f.bin', receivedBytes: 1, totalBytes: 1,
      state: 'completed' as const, startedAt: i,
    });
    dm.restore([...Array.from({ length: 250 }, (_, i) => mk(i, 'p1')), mk(999, 'p2'),
      { id: 'bad' } as never]);
    expect(dm.list().length).toBeLessThanOrEqual(201);
    expect(dm.list().some((d) => d.id === 'bad')).toBe(false);
    dm.forgetProfile('p2');
    expect(dm.list().some((d) => d.profileId === 'p2')).toBe(false);
    expect(dm.list().length).toBeGreaterThan(0);
  });
});

describe('audit regressions — profileStore', () => {
  it('dedupes duplicate profile ids and drops orphan records on load', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-store-'));
    const prof = (name: string) => ({
      id: 'dup-id', name, icon: '●', color: '#6d5df6', createdAt: 1,
      privacy: { userAgent: 123, javascriptEnabled: 'no' },
      proxy: { type: 'http', host: 'h.example.com', port: '8080' },
    });
    fs.writeFileSync(path.join(dir, 'veil-data.json'), JSON.stringify({
      profiles: [prof('First'), prof('Second')],
      activeProfileId: 'dup-id',
      history: [
        { id: 'h1', profileId: 'dup-id', url: 'https://a.com', title: '', visitedAt: 1 },
        { id: 'h2', profileId: 'ghost', url: 'https://b.com', title: '', visitedAt: 2 },
      ],
      bookmarks: [], downloads: [], theme: 'dark',
    }));
    const store = new ProfileStore(dir);
    const data = store.load();
    expect(data.profiles).toHaveLength(1);
    expect(data.profiles[0].name).toBe('First');
    expect(data.history.map((h) => h.id)).toEqual(['h1']);
    expect(data.profiles[0].privacy.userAgent).toBe('');
    expect(data.profiles[0].privacy.javascriptEnabled).toBe(true);
    expect(data.profiles[0].proxy.port).toBe(0);
  });
  it('corrupt file is backed up, not destroyed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-store-'));
    fs.writeFileSync(path.join(dir, 'veil-data.json'), '{not json');
    const store = new ProfileStore(dir);
    store.load();
    expect(fs.readdirSync(dir).some((f) => f.includes('.corrupt-'))).toBe(true);
    expect(store.profiles).toHaveLength(1);
  });
});

describe('audit regressions — sessionManager', () => {
  it('webRequest callback fires exactly once even if tracker callback throws', () => {
    const sess = mockSession();
    applyPrivacyToSession(sess as never, mockProfile(), () => { throw new Error('boom'); });
    let calls = 0;
    sess.handlers.before(
      { url: 'https://www.google-analytics.com/g/collect', resourceType: 'script' } as never,
      () => { calls++; },
    );
    expect(calls).toBe(1);
    forgetProfileSession('prof-1');
  });
  it('DNT handler returns {} when headers already correct', () => {
    const sess = mockSession();
    applyPrivacyToSession(sess as never, mockProfile(), () => undefined);
    let result: object | undefined;
    sess.handlers.send(
      { url: 'https://example.com', requestHeaders: { DNT: '1' } } as never,
      (r) => { result = r; },
    );
    expect(result).toEqual({});
    forgetProfileSession('prof-1');
  });
  it('proxyOnly ignores bypass list (no direct leak)', async () => {
    const server = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => socket.end('HTTP/1.1 200 Connection Established\r\n\r\n'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const sess = mockSession();
    const profile = mockProfile({
      proxy: { type: 'http', host: '127.0.0.1', port, proxyOnly: true, bypassList: '*' },
    });
    // '*' bypass is rejected by validation, so this also exercises invalid+proxyOnly blocking.
    const res = await applyProxyToSession(sess as never, profile);
    expect(res.ok).toBe(false);
    expect(JSON.stringify(sess.proxyConfigs)).toContain('127.0.0.1:9');
    server.close();
  });
  it('setProxy failure in proxyOnly mode retries fail-closed', async () => {
    const sess = mockSession();
    sess.failSetProxyTimes = 1;
    const profile = mockProfile({
      proxy: { type: 'none', host: '', port: 0, proxyOnly: true },
    });
    await expect(applyProxyToSession(sess as never, profile)).rejects.toThrow();
    expect(JSON.stringify(sess.proxyConfigs)).toContain('127.0.0.1:9');
  });
  it('proxy test fails fast on an endpoint flooding oversized data', async () => {
    const server = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', () => socket.write(Buffer.alloc(200_000, 65)));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    const res = await testProxyConnection({ type: 'http', host: '127.0.0.1', port, proxyOnly: false });
    expect(res.ok).toBe(false);
    server.close();
  });
});
