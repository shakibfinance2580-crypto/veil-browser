import type { PrivacyConfig } from '../shared/types';
import { isThirdParty } from './url';

/**
 * Well-known advertising / analytics / session-replay tracker domains.
 * A request is a tracker request when its hostname equals one of these
 * domains or is a subdomain of one. This is a curated blocklist, not a
 * substitute for a full filter list (e.g. EasyPrivacy); see
 * docs/KNOWN_LIMITATIONS.md.
 */
export const TRACKER_DOMAINS: string[] = [
  // Google advertising & analytics
  'google-analytics.com',
  'googletagmanager.com',
  'googlesyndication.com',
  'googleadservices.com',
  'doubleclick.net',
  'googletagservices.com',
  'adservice.google.com',
  'pagead2.googlesyndication.com',
  // Meta / Facebook
  'facebook.net',
  'connect.facebook.net',
  'graph.facebook.com',
  // Microsoft / Bing
  'bat.bing.com',
  'clarity.ms',
  'ads.microsoft.com',
  // Session replay & heatmaps
  'hotjar.com',
  'fullstory.com',
  'mouseflow.com',
  'smartlook.com',
  'logrocket.io',
  'logrocket.com',
  'sessioncam.com',
  'inspectlet.com',
  'crazyegg.com',
  // Product analytics
  'mixpanel.com',
  'segment.io',
  'segment.com',
  'amplitude.com',
  'heap.io',
  'heapanalytics.com',
  'pendo.io',
  'intercom.io',
  'intercomcdn.com',
  'drift.com',
  'crisp.chat',
  // Ad networks & exchanges
  'amazon-adsystem.com',
  'adsystem.com',
  'adnxs.com',
  'criteo.com',
  'criteo.net',
  'taboola.com',
  'outbrain.com',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'casalemedia.com',
  'advertising.com',
  'adroll.com',
  'quantserve.com',
  'scorecardresearch.com',
  'comscore.com',
  'chartbeat.com',
  'chartbeat.net',
  'parsely.com',
  'newrelic.com',
  'nr-data.net',
  'bugsnag.com',
  'sentry.io',
  // Social / marketing pixels & tag managers
  'snap.licdn.com',
  'ads.linkedin.com',
  'analytics.twitter.com',
  'static.ads-twitter.com',
  'analytics.tiktok.com',
  'business.tiktok.com',
  'tr.snapchat.com',
  'sc-static.net',
  'ct.pinterest.com',
  'hubspot.com',
  'hs-analytics.net',
  'hs-scripts.com',
  'hsforms.net',
  'marketo.net',
  'mktoresp.com',
  'pardot.com',
  'salesforce.com',
  'exacttarget.com',
  'adobedtm.com',
  'omtrdc.net',
  'demdex.net',
  'everesttech.net',
  'krxd.net',
  'bluekai.com',
  'exelator.com',
  'rlcdn.com',
  'agkn.com',
  'bidswitch.net',
  'sharethrough.com',
  'smartadserver.com',
  'teads.tv',
  'yieldmo.com',
  'media.net',
  'moatads.com',
  'adsafeprotected.com',
  'doubleverify.com',
  'iasds01.com',
  'zqtk.net',
  'turn.com',
  'mathtag.com',
  'simpli.fi',
  'serving-sys.com',
  'flashtalking.com',
  'eyeota.net',
  'adsrvr.org',
  'adform.net',
  'adition.com',
  'yieldlab.net',
  'gumgum.com',
  'triplelift.com',
  '33across.com',
  'sovrn.com',
  'lijit.com',
  'indexww.com',
  'districtm.io',
  'emxdgt.com',
  'sonobi.com',
  'conversantmedia.com',
  'dotomi.com',
  'tapad.com',
  'lotame.com',
  'crwdcntrl.net',
  'addthis.com',
  'sharethis.com',
  'disqus.com',
  'disquscdn.com',
  'onesignal.com',
  'pushwoosh.com',
  'braze.com',
  'appboy.com',
  'leanplum.com',
  'kameleoon.com',
  'optimizely.com',
  'vwo.com',
  'abtasty.com',
  'convert.com',
  'googleoptimize.com',
];

// De-duplicate while preserving order (a few domains are listed under
// more than one category above for readability).
const deduped = [...new Set(TRACKER_DOMAINS)];
TRACKER_DOMAINS.length = 0;
TRACKER_DOMAINS.push(...deduped);

const TRACKER_SET = new Set(TRACKER_DOMAINS);

/** Extract a lowercase hostname from a URL (or bare host[/path]) string. */
function hostnameOf(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  // Fast path for the overwhelmingly common http(s)/ws(s) request URL:
  // string slicing instead of a full URL parse on every subresource request.
  const schemeEnd = trimmed.indexOf('://');
  if (schemeEnd > 0 && schemeEnd <= 5) {
    let authority = trimmed.slice(schemeEnd + 3);
    const cut = authority.search(/[/?#]/);
    if (cut !== -1) authority = authority.slice(0, cut);
    const at = authority.lastIndexOf('@');
    if (at !== -1) authority = authority.slice(at + 1);
    if (authority.startsWith('[')) {
      const close = authority.indexOf(']');
      if (close === -1) return null;
      return authority.slice(1, close).toLowerCase() || null;
    }
    const colon = authority.lastIndexOf(':');
    if (colon !== -1) authority = authority.slice(0, colon);
    const host = authority.toLowerCase().replace(/\.$/, '');
    // Reject anything the URL parser would treat differently (percent-escapes,
    // credentials remnants, empty labels) by falling through to the slow path.
    if (/^[a-z0-9.-]+$/.test(host) && !host.startsWith('.') && !host.includes('..')) return host;
  }
  try {
    return new URL(trimmed).hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    // Bare host or host/path without a scheme, e.g. "www.google-analytics.com/g/collect"
    try {
      return new URL('https://' + trimmed).hostname.toLowerCase().replace(/\.$/, '') || null;
    } catch {
      return null;
    }
  }
}

/**
 * Bounded hostname -> isTracker cache. Pages fire hundreds of requests to a
 * handful of hosts; the parent-domain walk is cheap but repeated. Capped so
 * a hostile page cycling unique subdomains cannot grow it without bound.
 */
const TRACKER_CACHE_MAX = 2048;
const trackerCache = new Map<string, boolean>();

/**
 * True when the URL's hostname equals a known tracker domain or is a
 * subdomain of one. Lookalike hosts (evilgoogle-analytics.com,
 * google-analytics.com.evil.example) do NOT match.
 */
export function isTrackerUrl(url: string): boolean {
  const host = hostnameOf(url);
  if (!host) return false;
  const cached = trackerCache.get(host);
  if (cached !== undefined) return cached;
  let result = TRACKER_SET.has(host);
  if (!result) {
    // Walk parent domains: a.b.doubleclick.net -> b.doubleclick.net -> doubleclick.net
    let idx = host.indexOf('.');
    while (idx !== -1) {
      if (TRACKER_SET.has(host.slice(idx + 1))) { result = true; break; }
      idx = host.indexOf('.', idx + 1);
    }
  }
  if (trackerCache.size >= TRACKER_CACHE_MAX) trackerCache.clear();
  trackerCache.set(host, result);
  return result;
}

/** DNT header to add to outgoing requests when the profile enables it. */
export function doNotTrackHeader(cfg: PrivacyConfig): Record<string, string> {
  return cfg?.doNotTrack ? { DNT: '1' } : {};
}

/**
 * Whether a Set-Cookie / cookie-bearing response for `requestUrl` should be
 * blocked because it is third-party relative to `pageUrl` and the profile
 * blocks third-party cookies.
 */
export function shouldBlockThirdPartyCookie(
  requestUrl: string,
  pageUrl: string,
  cfg: PrivacyConfig,
): boolean {
  if (!cfg?.blockThirdPartyCookies) return false;
  if (!requestUrl || !pageUrl) return false;
  return isThirdParty(requestUrl, pageUrl);
}

/** Small deterministic string hash (FNV-1a) used to seed canvas noise. */
function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * JavaScript source to execute in the page's main world
 * (webContents.executeJavaScript) implementing canvas and WebGL
 * fingerprinting resistance for the profile's privacy config.
 *
 * - Canvas: toDataURL/toBlob/getImageData return a copy with a tiny,
 *   deterministic (seeded) perturbation, so repeated reads within the
 *   session are consistent and do not reveal the raw rendering.
 * - WebGL: UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL return generic
 *   values, the WEBGL_debug_renderer_info extension is hidden, and a few
 *   capability parameters are capped to common values.
 * - Double injection is prevented with a window flag; everything is
 *   wrapped in try/catch so a hostile/odd page cannot break the guard.
 *
 * Returns '' when neither protection is enabled.
 */
export function fingerprintGuardScript(cfg: PrivacyConfig, seedOverride?: number): string {
  if (!cfg || (!cfg.canvasProtection && !cfg.webglProtection)) return '';

  const seed =
    seedOverride !== undefined
      ? seedOverride >>> 0
      : hashSeed(
          JSON.stringify({
            c: cfg.canvasProtection,
            w: cfg.webglProtection,
            ua: cfg.userAgent || '',
          }),
        );

  const parts: string[] = [];
  parts.push('(function () {');
  parts.push('  try {');
  parts.push('    if (window.__veilFingerprintGuard) return;');
  parts.push(
    "    Object.defineProperty(window, '__veilFingerprintGuard', { value: true, configurable: false, enumerable: false });",
  );
  // Deterministic per-index pseudo-random value in [0, 1). Pure function of
  // (seed, index): repeated reads produce identical noise, no Math.random.
  parts.push('    var __veilSeed = ' + String(seed) + ';');
  parts.push('    function __veilRand(index) {');
  parts.push('      var x = (__veilSeed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;');
  parts.push('      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;');
  parts.push('      return (x >>> 0) / 4294967296;');
  parts.push('    }');

  if (cfg.canvasProtection) {
    parts.push(
      [
        '    // ---- Canvas fingerprinting protection ----',
        '    function __veilPerturb(imageData) {',
        '      try {',
        '        var data = imageData.data;',
        '        for (var i = 0; i < data.length; i += 4) {',
        '          // Touch roughly 1 in 64 pixels, by at most 1 step, deterministically.',
        '          if (__veilRand(i) < 0.015625) {',
        '            var delta = __veilRand(i + 1) < 0.5 ? -1 : 1;',
        '            data[i] = Math.max(0, Math.min(255, data[i] + delta));',
        '          }',
        '        }',
        '      } catch (e) { /* leave data untouched */ }',
        '      return imageData;',
        '    }',
        '    function __veilNoisyCopy(canvas) {',
        '      var copy = document.createElement("canvas");',
        '      copy.width = canvas.width;',
        '      copy.height = canvas.height;',
        '      var ctx = copy.getContext("2d");',
        '      if (!ctx) return null;',
        '      ctx.drawImage(canvas, 0, 0);',
        '      if (copy.width > 0 && copy.height > 0) {',
        '        var img = __veilOrigGetImageData.call(ctx, 0, 0, copy.width, copy.height);',
        '        ctx.putImageData(__veilPerturb(img), 0, 0);',
        '      }',
        '      return copy;',
        '    }',
        '    var __veilOrigGetImageData =',
        '      typeof CanvasRenderingContext2D !== "undefined"',
        '        ? CanvasRenderingContext2D.prototype.getImageData',
        '        : null;',
        '    if (__veilOrigGetImageData) {',
        '      CanvasRenderingContext2D.prototype.getImageData = function () {',
        '        var result = __veilOrigGetImageData.apply(this, arguments);',
        '        try {',
        '          var copy = new ImageData(',
        '            new Uint8ClampedArray(result.data), result.width, result.height);',
        '          return __veilPerturb(copy);',
        '        } catch (e) { return result; }',
        '      };',
        '    }',
        '    if (typeof HTMLCanvasElement !== "undefined") {',
        '      var __veilOrigToDataURL = HTMLCanvasElement.prototype.toDataURL;',
        '      HTMLCanvasElement.prototype.toDataURL = function () {',
        '        try {',
        '          var copy = __veilNoisyCopy(this);',
        '          if (copy) return __veilOrigToDataURL.apply(copy, arguments);',
        '        } catch (e) { /* fall through to original */ }',
        '        return __veilOrigToDataURL.apply(this, arguments);',
        '      };',
        '      var __veilOrigToBlob = HTMLCanvasElement.prototype.toBlob;',
        '      if (__veilOrigToBlob) {',
        '        HTMLCanvasElement.prototype.toBlob = function () {',
        '          try {',
        '            var copy = __veilNoisyCopy(this);',
        '            if (copy) return __veilOrigToBlob.apply(copy, arguments);',
        '          } catch (e) { /* fall through to original */ }',
        '          return __veilOrigToBlob.apply(this, arguments);',
        '        };',
        '      }',
        '    }',
      ].join('\n'),
    );
  }

  if (cfg.webglProtection) {
    parts.push(
      [
        '    // ---- WebGL fingerprinting protection ----',
        '    var __veilGenericParams = {',
        '      37445: "Generic Vendor",', // UNMASKED_VENDOR_WEBGL
        '      37446: "Generic Renderer",', // UNMASKED_RENDERER_WEBGL
        '      7936: "WebKit",', // VENDOR
        '      7937: "WebKit WebGL",', // RENDERER
        '      7938: "WebGL 1.0 (OpenGL ES 2.0 Chromium)"', // VERSION
        '    };',
        '    function __veilWrapWebGL(proto, isWebGL2) {',
        '      if (!proto) return;',
        '      var origGetParameter = proto.getParameter;',
        '      proto.getParameter = function (pname) {',
        '        if (pname === 7938) return isWebGL2 ? "WebGL 2.0 (OpenGL ES 3.0 Chromium)" : __veilGenericParams[7938];',
        '        if (pname === 35724) return isWebGL2 ? "WebGL GLSL ES 3.00 (OpenGL ES GLSL ES 3.0 Chromium)" : "WebGL GLSL ES 1.00 (OpenGL ES GLSL ES 1.0 Chromium)";',
        '        if (Object.prototype.hasOwnProperty.call(__veilGenericParams, pname)) {',
        '          return __veilGenericParams[pname];',
        '        }',
        '        var value = origGetParameter.call(this, pname);',
        '        // Cap a few capability values that vary by GPU to common levels.',
        '        if (pname === 3379 && typeof value === "number" && value > 8192) return 8192;', // MAX_TEXTURE_SIZE
        '        if (pname === 34076 && typeof value === "number" && value > 8192) return 8192;', // MAX_CUBE_MAP_TEXTURE_SIZE
        '        if (pname === 34024 && typeof value === "number" && value > 16384) return 16384;', // MAX_RENDERBUFFER_SIZE
        '        return value;',
        '      };',
        '      var origGetExtension = proto.getExtension;',
        '      proto.getExtension = function (name) {',
        '        if (name === "WEBGL_debug_renderer_info") return null;',
        '        return origGetExtension.call(this, name);',
        '      };',
        '      var origGetSupportedExtensions = proto.getSupportedExtensions;',
        '      if (origGetSupportedExtensions) {',
        '        proto.getSupportedExtensions = function () {',
        '          var exts = origGetSupportedExtensions.call(this) || [];',
        '          return exts.filter(function (e) { return e !== "WEBGL_debug_renderer_info"; });',
        '        };',
        '      }',
        '    }',
        '    if (typeof WebGLRenderingContext !== "undefined") {',
        '      __veilWrapWebGL(WebGLRenderingContext.prototype, false);',
        '    }',
        '    if (typeof WebGL2RenderingContext !== "undefined") {',
        '      __veilWrapWebGL(WebGL2RenderingContext.prototype, true);',
        '    }',
      ].join('\n'),
    );
  }

  parts.push('  } catch (e) { /* fingerprint guard must never break the page */ }');
  parts.push('})();');
  return parts.join('\n');
}
