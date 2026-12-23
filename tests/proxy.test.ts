import { describe, expect, it } from 'vitest';
import {
  FAIL_CLOSED_PROXY_RULES,
  buildProxyRules,
  isProxyConfigUsable,
  resolveEffectiveProxy,
  validateProxy,
} from '../src/core/proxy';
import { DEFAULT_PROXY, type ProxyConfig } from '../src/shared/types';

const cfg = (patch: Partial<ProxyConfig>): ProxyConfig => ({
  type: 'http',
  host: 'proxy.example.com',
  port: 8080,
  proxyOnly: false,
  ...patch,
});

describe('buildProxyRules', () => {
  it('none -> direct (empty rules)', () => {
    expect(buildProxyRules(DEFAULT_PROXY)).toBe('');
    expect(buildProxyRules(cfg({ type: 'none', host: '', port: 0 }))).toBe('');
  });

  it('http -> per-scheme rules', () => {
    expect(buildProxyRules(cfg({}))).toBe(
      'http=proxy.example.com:8080;https=proxy.example.com:8080',
    );
  });

  it('https -> TLS-to-proxy scheme-qualified rules', () => {
    expect(buildProxyRules(cfg({ type: 'https', port: 443 }))).toBe(
      'http=https://proxy.example.com:443;https=https://proxy.example.com:443',
    );
  });

  it('socks5 -> socks5:// endpoint', () => {
    expect(buildProxyRules(cfg({ type: 'socks5', host: '127.0.0.1', port: 1080 }))).toBe(
      'socks5://127.0.0.1:1080',
    );
  });

  it('brackets bare IPv6 hosts, keeps bracketed ones', () => {
    expect(buildProxyRules(cfg({ host: '::1', port: 3128 }))).toBe('http=[::1]:3128;https=[::1]:3128');
    expect(buildProxyRules(cfg({ type: 'socks5', host: '[2001:db8::1]', port: 1080 }))).toBe(
      'socks5://[2001:db8::1]:1080',
    );
  });

  it('invalid non-none config never formats to direct', () => {
    expect(buildProxyRules(cfg({ host: '' }))).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(buildProxyRules(cfg({ port: 0 }))).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(buildProxyRules(cfg({ host: 'bad host' }))).toBe(FAIL_CLOSED_PROXY_RULES);
  });

  it('FAIL_CLOSED rules point at a dead loopback endpoint', () => {
    expect(FAIL_CLOSED_PROXY_RULES).toBe('http=127.0.0.1:9;https=127.0.0.1:9');
  });
});

describe('validateProxy', () => {
  it('accepts none regardless of host/port', () => {
    expect(validateProxy(DEFAULT_PROXY)).toBeNull();
    expect(validateProxy(cfg({ type: 'none', host: 'whatever', port: 0 }))).toBeNull();
  });

  it('accepts hostname, IPv4, IPv6, localhost, FQDN dot', () => {
    for (const host of ['proxy.example.com', '192.168.1.10', '::1', '2001:db8::1', '[::1]', 'localhost', 'proxy.example.com.', 'a-b.c-d.example']) {
      expect(validateProxy(cfg({ host })), host).toBeNull();
    }
  });

  it('requires a host', () => {
    expect(validateProxy(cfg({ host: '' }))).toMatch(/required/);
    expect(validateProxy(cfg({ host: '   ' }))).toMatch(/required/);
  });

  it('rejects spaces and schemes in host', () => {
    expect(validateProxy(cfg({ host: 'my proxy.com' }))).toMatch(/spaces/);
    expect(validateProxy(cfg({ host: 'http://proxy.example.com' }))).toMatch(/scheme/);
    expect(validateProxy(cfg({ host: 'socks5://127.0.0.1' }))).toMatch(/scheme/);
  });

  it('rejects path/credentials/port-in-host', () => {
    expect(validateProxy(cfg({ host: 'proxy.example.com/path' }))).not.toBeNull();
    expect(validateProxy(cfg({ host: 'user@proxy.example.com' }))).not.toBeNull();
    expect(validateProxy(cfg({ host: 'proxy.example.com:8080' }))).toMatch(/port field/);
  });

  it('rejects malformed IPs and hostnames', () => {
    for (const host of ['999.1.1.1', '1.2.3', '01.2.3.4', '-bad.com', 'bad-.com', 'bad..com', 'under_score.com', '::fffff', '1:2:3']) {
      expect(validateProxy(cfg({ host })), host).not.toBeNull();
    }
  });

  it('enforces port range and integrality', () => {
    for (const port of [0, -1, 65536, 80.5, NaN]) {
      expect(validateProxy(cfg({ port })), String(port)).toMatch(/port/);
    }
    expect(validateProxy(cfg({ port: 1 }))).toBeNull();
    expect(validateProxy(cfg({ port: 65535 }))).toBeNull();
  });

  it('rejects bad username, allows normal credentials', () => {
    expect(validateProxy(cfg({ username: 'a b' }))).toMatch(/username/);
    expect(validateProxy(cfg({ username: 'a:b' }))).toMatch(/username/);
    expect(validateProxy(cfg({ username: 'alice', password: 's3cret:p@ss word' }))).toBeNull();
  });

  it('rejects unknown runtime type', () => {
    expect(validateProxy(cfg({ type: 'ftp' as ProxyConfig['type'] }))).toMatch(/Unsupported/);
  });
});

describe('isProxyConfigUsable', () => {
  it('true for none and valid configs, false for invalid', () => {
    expect(isProxyConfigUsable(DEFAULT_PROXY)).toBe(true);
    expect(isProxyConfigUsable(cfg({ type: 'socks5', host: '127.0.0.1', port: 1080 }))).toBe(true);
    expect(isProxyConfigUsable(cfg({ host: '' }))).toBe(false);
    expect(isProxyConfigUsable(cfg({ port: 70000 }))).toBe(false);
  });
});

describe('resolveEffectiveProxy — fail-closed matrix', () => {
  it('none + proxyOnly off -> direct, not blocked (any reachability)', () => {
    for (const reachable of [true, false, null] as const) {
      const r = resolveEffectiveProxy(DEFAULT_PROXY, reachable);
      expect(r).toMatchObject({ rules: '', blocked: false });
    }
  });

  it('none + proxyOnly on -> blocked with dead rules', () => {
    const r = resolveEffectiveProxy({ ...DEFAULT_PROXY, proxyOnly: true }, null);
    expect(r.blocked).toBe(true);
    expect(r.rules).toBe(FAIL_CLOSED_PROXY_RULES);
  });

  it('reachable proxy -> configured rules', () => {
    const r = resolveEffectiveProxy(cfg({ proxyOnly: true }), true);
    expect(r).toMatchObject({ rules: 'http=proxy.example.com:8080;https=proxy.example.com:8080', blocked: false });
  });

  it('unreachable + proxyOnly -> BLOCKED, dead rules, never direct', () => {
    const r = resolveEffectiveProxy(cfg({ proxyOnly: true }), false);
    expect(r.blocked).toBe(true);
    expect(r.rules).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(r.rules).not.toBe('');
    expect(r.reason).toMatch(/blocked/);
  });

  it('unverified + proxyOnly -> BLOCKED until verified', () => {
    const r = resolveEffectiveProxy(cfg({ type: 'socks5', host: '127.0.0.1', port: 1080, proxyOnly: true }), null);
    expect(r.blocked).toBe(true);
    expect(r.rules).toBe(FAIL_CLOSED_PROXY_RULES);
    expect(r.reason).toMatch(/not been verified/);
  });

  it('unreachable + proxyOnly off -> direct, reason notes fallback allowed by user setting', () => {
    const r = resolveEffectiveProxy(cfg({ proxyOnly: false }), false);
    expect(r).toMatchObject({ rules: '', blocked: false });
    expect(r.reason).toMatch(/fallback allowed by your setting/);
  });

  it('unverified + proxyOnly off -> configured proxy applied (no direct leak)', () => {
    const r = resolveEffectiveProxy(cfg({ proxyOnly: false }), null);
    expect(r).toMatchObject({ rules: 'http=proxy.example.com:8080;https=proxy.example.com:8080', blocked: false });
  });

  it('invalid + proxyOnly -> BLOCKED; invalid + proxyOnly off -> direct with reason', () => {
    const bad = cfg({ host: 'bad host' });
    expect(resolveEffectiveProxy({ ...bad, proxyOnly: true }, true)).toMatchObject({
      rules: FAIL_CLOSED_PROXY_RULES,
      blocked: true,
    });
    const r = resolveEffectiveProxy({ ...bad, proxyOnly: false }, true);
    expect(r).toMatchObject({ rules: '', blocked: false });
    expect(r.reason).toMatch(/Invalid proxy/);
  });

  it('socks5 reachable -> socks5 rules; socks5 unreachable+proxyOnly -> dead rules', () => {
    const s = cfg({ type: 'socks5', host: '10.0.0.2', port: 1080, proxyOnly: true });
    expect(resolveEffectiveProxy(s, true).rules).toBe('socks5://10.0.0.2:1080');
    expect(resolveEffectiveProxy(s, false).rules).toBe(FAIL_CLOSED_PROXY_RULES);
  });
});

describe('audit regressions — proxy', () => {
  it('rejects catch-all bypass while proxy-only (would defeat fail-closed)', () => {
    expect(validateProxy(cfg({ proxyOnly: true, bypassList: '*' }))).toMatch(/bypass/i);
    expect(validateProxy(cfg({ proxyOnly: true, bypassList: '<local>; *' }))).toMatch(/bypass/i);
    expect(validateProxy(cfg({ proxyOnly: false, bypassList: '*' }))).toBeNull();
    expect(validateProxy(cfg({ proxyOnly: true, bypassList: '<local>' }))).toBeNull();
  });
});
