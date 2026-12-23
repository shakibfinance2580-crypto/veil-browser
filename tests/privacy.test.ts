import { describe, expect, it } from 'vitest';
import {
  TRACKER_DOMAINS,
  doNotTrackHeader,
  fingerprintGuardScript,
  isTrackerUrl,
  shouldBlockThirdPartyCookie,
} from '../src/core/privacy';
import { DEFAULT_PRIVACY, type PrivacyConfig } from '../src/shared/types';

function cfg(patch: Partial<PrivacyConfig> = {}): PrivacyConfig {
  return { ...DEFAULT_PRIVACY, ...patch };
}

describe('TRACKER_DOMAINS', () => {
  it('contains at least 60 domains', () => {
    expect(TRACKER_DOMAINS.length).toBeGreaterThanOrEqual(60);
  });

  it('has no duplicates and all entries are lowercase bare domains', () => {
    expect(new Set(TRACKER_DOMAINS).size).toBe(TRACKER_DOMAINS.length);
    for (const d of TRACKER_DOMAINS) {
      expect(d).toBe(d.toLowerCase());
      expect(d).not.toContain('/');
      expect(d).not.toContain('://');
      expect(d).toContain('.');
    }
  });

  it('includes the well-known trackers named in the spec', () => {
    for (const d of [
      'google-analytics.com',
      'doubleclick.net',
      'facebook.net',
      'hotjar.com',
      'mixpanel.com',
      'segment.io',
      'amplitude.com',
      'fullstory.com',
      'clarity.ms',
      'bat.bing.com',
    ]) {
      expect(TRACKER_DOMAINS).toContain(d);
    }
  });
});

describe('isTrackerUrl', () => {
  it('matches an exact tracker hostname', () => {
    expect(isTrackerUrl('https://google-analytics.com/g/collect?v=2')).toBe(true);
    expect(isTrackerUrl('https://doubleclick.net/activity')).toBe(true);
  });

  it('matches subdomains of tracker domains', () => {
    expect(isTrackerUrl('https://www.google-analytics.com/analytics.js')).toBe(true);
    expect(isTrackerUrl('https://stats.g.doubleclick.net/r/collect')).toBe(true);
    expect(isTrackerUrl('https://connect.facebook.net/en_US/fbevents.js')).toBe(true);
    expect(isTrackerUrl('https://a.b.c.hotjar.com/script.js')).toBe(true);
  });

  it('is case-insensitive and ignores port/path/query', () => {
    expect(isTrackerUrl('HTTPS://WWW.Google-Analytics.COM:443/x?y=1')).toBe(true);
  });

  it('does not match ordinary sites', () => {
    expect(isTrackerUrl('https://example.com/')).toBe(false);
    expect(isTrackerUrl('https://en.wikipedia.org/wiki/Privacy')).toBe(false);
    expect(isTrackerUrl('https://duckduckgo.com/?q=test')).toBe(false);
  });

  it('does not match lookalike hosts', () => {
    expect(isTrackerUrl('https://evilgoogle-analytics.com/')).toBe(false);
    expect(isTrackerUrl('https://notdoubleclick.net/')).toBe(false);
    expect(isTrackerUrl('https://google-analytics.com.evil.example/')).toBe(false);
    expect(isTrackerUrl('https://example.com/google-analytics.com')).toBe(false);
  });

  it('handles invalid input without throwing', () => {
    expect(isTrackerUrl('')).toBe(false);
    expect(isTrackerUrl('not a url')).toBe(false);
    expect(isTrackerUrl('://missing-scheme')).toBe(false);
  });

  it('matches bare host/path strings without a scheme', () => {
    expect(isTrackerUrl('www.google-analytics.com/analytics.js')).toBe(true);
    expect(isTrackerUrl('example.com/page')).toBe(false);
  });
});

describe('fingerprintGuardScript', () => {
  it('returns empty string when both protections are off', () => {
    expect(
      fingerprintGuardScript(cfg({ canvasProtection: false, webglProtection: false })),
    ).toBe('');
  });

  it('produces syntactically valid JS for every config combination', () => {
    for (const canvasProtection of [true, false]) {
      for (const webglProtection of [true, false]) {
        const script = fingerprintGuardScript(cfg({ canvasProtection, webglProtection }));
        // Parse-check only; executing requires a DOM.
        expect(() => new Function(script)).not.toThrow();
      }
    }
  });

  it('guards against double injection and wraps in try/catch IIFE', () => {
    const script = fingerprintGuardScript(cfg());
    expect(script).toContain('__veilFingerprintGuard');
    expect(script.trimStart().startsWith('(function')).toBe(true);
    expect(script).toContain('try {');
    expect(script).toContain('catch');
  });

  it('wraps canvas APIs only when canvasProtection is on', () => {
    const on = fingerprintGuardScript(cfg({ canvasProtection: true, webglProtection: false }));
    expect(on).toContain('HTMLCanvasElement.prototype.toDataURL');
    expect(on).toContain('HTMLCanvasElement.prototype.toBlob');
    expect(on).toContain('CanvasRenderingContext2D.prototype.getImageData');

    const off = fingerprintGuardScript(cfg({ canvasProtection: false, webglProtection: true }));
    expect(off).not.toContain('toDataURL');
    expect(off).not.toContain('getImageData');
  });

  it('uses seeded deterministic noise, never Math.random in the page', () => {
    const script = fingerprintGuardScript(cfg());
    expect(script).not.toContain('Math.random');
    expect(script).toContain('__veilSeed');
    expect(script).toContain('__veilRand');
    // Same config -> same seed/script, so repeated reads are consistent.
    expect(fingerprintGuardScript(cfg())).toBe(script);
  });

  it('embeds an explicit seed override when provided', () => {
    const script = fingerprintGuardScript(cfg(), 123456789);
    expect(script).toContain('var __veilSeed = 123456789;');
    expect(() => new Function(script)).not.toThrow();
  });

  it('spoofs WebGL unmasked vendor/renderer only when webglProtection is on', () => {
    const on = fingerprintGuardScript(cfg({ canvasProtection: false, webglProtection: true }));
    expect(on).toContain('37445'); // UNMASKED_VENDOR_WEBGL
    expect(on).toContain('37446'); // UNMASKED_RENDERER_WEBGL
    expect(on).toContain('Generic Vendor');
    expect(on).toContain('Generic Renderer');
    expect(on).toContain('WebGLRenderingContext');
    expect(on).toContain('WebGL2RenderingContext');
    expect(on).toContain('WEBGL_debug_renderer_info');

    const off = fingerprintGuardScript(cfg({ canvasProtection: true, webglProtection: false }));
    expect(off).not.toContain('37445');
    expect(off).not.toContain('WebGLRenderingContext');
  });
});

describe('shouldBlockThirdPartyCookie', () => {
  it('blocks third-party cookies when the setting is on', () => {
    expect(
      shouldBlockThirdPartyCookie(
        'https://tracker.example.net/pixel.gif',
        'https://news.example.com/article',
        cfg({ blockThirdPartyCookies: true }),
      ),
    ).toBe(true);
  });

  it('allows first-party (including subdomain) cookies', () => {
    expect(
      shouldBlockThirdPartyCookie(
        'https://cdn.example.com/app.js',
        'https://www.example.com/',
        cfg({ blockThirdPartyCookies: true }),
      ),
    ).toBe(false);
    expect(
      shouldBlockThirdPartyCookie(
        'https://example.com/api',
        'https://example.com/',
        cfg({ blockThirdPartyCookies: true }),
      ),
    ).toBe(false);
  });

  it('never blocks when the setting is off', () => {
    expect(
      shouldBlockThirdPartyCookie(
        'https://tracker.example.net/pixel.gif',
        'https://news.example.com/article',
        cfg({ blockThirdPartyCookies: false }),
      ),
    ).toBe(false);
  });

  it('handles empty urls safely', () => {
    expect(shouldBlockThirdPartyCookie('', 'https://example.com/', cfg())).toBe(false);
    expect(shouldBlockThirdPartyCookie('https://tracker.example.net/', '', cfg())).toBe(false);
  });
});

describe('doNotTrackHeader', () => {
  it('returns DNT: 1 when enabled and nothing when disabled', () => {
    expect(doNotTrackHeader(cfg({ doNotTrack: true }))).toEqual({ DNT: '1' });
    expect(doNotTrackHeader(cfg({ doNotTrack: false }))).toEqual({});
  });
});

describe('audit regressions — privacy', () => {
  it('fast-path hostname parsing agrees on ports, userinfo, trailing dots', () => {
    expect(isTrackerUrl('https://user:pass@www.google-analytics.com:8443/g/collect')).toBe(true);
    expect(isTrackerUrl('https://www.google-analytics.com./g/collect')).toBe(true);
    expect(isTrackerUrl('https://example.com:443/page')).toBe(false);
    expect(isTrackerUrl('wss://connect.facebook.net/socket')).toBe(true);
    expect(isTrackerUrl('https://[::1]:8080/x')).toBe(false);
  });
  it('WebGL2 guard reports WebGL2 version strings, WebGL1 reports WebGL1', () => {
    const script = fingerprintGuardScript(cfg({ canvasProtection: false, webglProtection: true }));
    expect(script).toContain('WebGL 2.0 (OpenGL ES 3.0 Chromium)');
    expect(script).toContain('WebGL GLSL ES 3.00');
    expect(script).toContain('isWebGL2');
  });
  it('null config does not throw', () => {
    expect(doNotTrackHeader(null as never)).toEqual({});
    expect(shouldBlockThirdPartyCookie('https://a.com', 'https://b.com', null as never)).toBe(false);
    expect(fingerprintGuardScript(null as never)).toBe('');
  });
});
