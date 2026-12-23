import { describe, expect, it } from 'vitest';
import {
  PRESETS,
  buildInjectionScript,
  defaultFingerprint,
  hashSeed,
  mulberry32,
  randomFingerprint,
} from '../src/core/fingerprint';

describe('PRESETS', () => {
  it('has at least 6 presets covering Windows, Mac and Linux', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(6);
    const platforms = PRESETS.map((p) => p.config.platform);
    expect(platforms).toContain('Win32');
    expect(platforms).toContain('MacIntel');
    expect(platforms.some((p) => p.startsWith('Linux'))).toBe(true);
  });

  it('presets are sane and internally consistent', () => {
    const ids = new Set<string>();
    for (const p of PRESETS) {
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      const c = p.config;
      expect(c.userAgent).toContain('Chrome/');
      expect(c.screenWidth).toBeGreaterThanOrEqual(1024);
      expect(c.screenHeight).toBeGreaterThanOrEqual(600);
      expect(c.hardwareConcurrency).toBeGreaterThanOrEqual(2);
      expect(c.deviceMemory).toBeGreaterThanOrEqual(2);
      expect(c.webglVendor.length).toBeGreaterThan(0);
      expect(c.webglRenderer.length).toBeGreaterThan(0);
      expect(c.language).toMatch(/^[a-z]{2}(-[A-Z]{2})?$/);
      expect(c.languages[0]).toBe(c.language);
      // UA OS must match platform
      if (c.platform === 'Win32') expect(c.userAgent).toContain('Windows NT');
      if (c.platform === 'MacIntel') expect(c.userAgent).toContain('Macintosh');
      if (c.platform.startsWith('Linux')) expect(c.userAgent).toContain('Linux');
      // timezone must be a valid IANA zone
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: c.timezone })).not.toThrow();
    }
  });
});

describe('randomFingerprint / defaultFingerprint', () => {
  it('is deterministic for the same seed', () => {
    expect(randomFingerprint('profile-abc')).toEqual(randomFingerprint('profile-abc'));
    expect(defaultFingerprint('p1')).toEqual(defaultFingerprint('p1'));
    expect(defaultFingerprint('p1').seed).toBe('p1');
  });

  it('different seeds usually give different configs', () => {
    const cfgs = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) =>
      JSON.stringify(randomFingerprint(s)),
    );
    expect(new Set(cfgs).size).toBeGreaterThan(3);
  });

  it('generates a seed when none given', () => {
    const cfg = randomFingerprint();
    expect(cfg.seed.length).toBeGreaterThan(0);
    expect(cfg.canvasNoise).toBe(true);
    expect(cfg.audioNoise).toBe(true);
  });

  it('hashSeed and mulberry32 are deterministic', () => {
    expect(hashSeed('veil')).toBe(hashSeed('veil'));
    expect(hashSeed('veil')).not.toBe(hashSeed('veil2'));
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);
  });
});

describe('buildInjectionScript', () => {
  const cfg = {
    ...randomFingerprint('test-seed'),
    timezone: 'Asia/Dhaka',
    language: 'en-GB',
    languages: ['en-GB', 'en'],
    screenWidth: 1680,
    screenHeight: 1050,
    webglVendor: 'Google Inc. (NVIDIA)',
    webglRenderer: 'ANGLE (NVIDIA, Test Renderer)',
    platform: 'Win32',
  };
  const script = buildInjectionScript(cfg);

  it('parses as valid JavaScript', () => {
    expect(() => new Function(script)).not.toThrow();
  });

  it('embeds timezone, language, screen and WebGL values', () => {
    expect(script).toContain('Asia/Dhaka');
    expect(script).toContain('en-GB');
    expect(script).toContain('1680');
    expect(script).toContain('1050');
    expect(script).toContain('Google Inc. (NVIDIA)');
    expect(script).toContain('ANGLE (NVIDIA, Test Renderer)');
    expect(script).toContain('37445');
    expect(script).toContain('37446');
  });

  it('has idempotency guard and no external references', () => {
    expect(script).toContain('__veilFingerprint');
    expect(script).not.toMatch(/https?:\/\//);
    expect(script).not.toContain('require(');
    expect(script).not.toContain('import(');
  });

  it('different seeds produce different canvas noise parameters', () => {
    const s1 = buildInjectionScript(randomFingerprint('seed-one'));
    const s2 = buildInjectionScript(randomFingerprint('seed-two'));
    const noiseSeed = (s: string) => {
      const m = s.match(/"noiseSeed":(\d+)/);
      return m ? m[1] : null;
    };
    expect(noiseSeed(s1)).not.toBeNull();
    expect(noiseSeed(s1)).not.toBe(noiseSeed(s2));
    // same seed → identical script
    expect(buildInjectionScript(randomFingerprint('seed-one'))).toBe(s1);
  });

  it('escapes hostile config strings safely', () => {
    const evil = { ...cfg, webglRenderer: 'x</script><script>alert(1)' };
    const s = buildInjectionScript(evil);
    expect(s).not.toContain('</script>');
    expect(() => new Function(s)).not.toThrow();
  });
});
