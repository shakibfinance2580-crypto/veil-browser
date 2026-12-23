/**
 * Veil Browser — per-profile fingerprint configuration (v0.3, AdsPower-style).
 *
 * HONEST LIMITATIONS (read before claiming "anti-detect"):
 * - The injection script runs via webContents.executeJavaScript after
 *   navigation starts (dom-ready / did-start-navigation). Scripts that run
 *   before injection can observe real values. This is a race Chromium
 *   extensions mitigate with document_start; Electron has no true
 *   document_start main-world hook for arbitrary pages, so we cannot either.
 * - Overrides are JavaScript-level: a determined detector can spot them via
 *   Function.prototype.toString, property descriptors, prototype inspection,
 *   iframe/worker contexts (workers are NOT covered), or inconsistencies
 *   between spoofed values (e.g. screen vs window size, UA vs TLS/JA3,
 *   IP geolocation vs timezone). Keep preset fields mutually consistent.
 * - Canvas/Audio noise is a small seeded perturbation: it changes the hash
 *   per profile and is stable within a profile, but it is not proof against
 *   advanced fingerprinting (e.g. multi-read averaging, geometry/text
 *   metrics, font enumeration, WebGL rendering output beyond vendor/renderer
 *   strings, which we do not alter).
 * - Timezone spoof covers Intl.DateTimeFormat and Date.getTimezoneOffset;
 *   Date's local-time getters (getHours etc.) still use the OS timezone.
 * - Screen spoof covers screen.* properties, not the real window size,
 *   devicePixelRatio, or media queries.
 * This raises the bar for casual multi-account correlation; it does not make
 * a profile indistinguishable from a real separate machine.
 */
import type { FingerprintConfig } from '../shared/types';

export interface FingerprintPreset {
  id: string;
  name: string;
  config: Omit<FingerprintConfig, 'seed'>;
}

const CHROME = '138.0.0.0';

function base(
  partial: Partial<Omit<FingerprintConfig, 'seed'>>,
): Omit<FingerprintConfig, 'seed'> {
  return {
    userAgent: '',
    platform: 'Win32',
    language: 'en-US',
    languages: ['en-US', 'en'],
    timezone: 'America/New_York',
    screenWidth: 1920,
    screenHeight: 1080,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 0,
    canvasNoise: true,
    webglVendor: '',
    webglRenderer: '',
    audioNoise: true,
    ...partial,
  };
}

export const PRESETS: FingerprintPreset[] = [
  {
    id: 'win11-intel-uhd',
    name: 'Windows 11 · Intel UHD Graphics',
    config: base({
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Win32',
      webglVendor: 'Google Inc. (Intel)',
      webglRenderer:
        'ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      screenWidth: 1920, screenHeight: 1080, hardwareConcurrency: 8, deviceMemory: 8,
    }),
  },
  {
    id: 'win10-nvidia-rtx3060',
    name: 'Windows 10 · NVIDIA RTX 3060',
    config: base({
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Win32',
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer:
        'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      screenWidth: 2560, screenHeight: 1440, hardwareConcurrency: 12, deviceMemory: 16,
    }),
  },
  {
    id: 'win11-amd-radeon',
    name: 'Windows 11 · AMD Radeon',
    config: base({
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Win32',
      webglVendor: 'Google Inc. (AMD)',
      webglRenderer:
        'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      screenWidth: 1920, screenHeight: 1080, hardwareConcurrency: 16, deviceMemory: 16,
    }),
  },
  {
    id: 'win11-laptop-1366',
    name: 'Windows 11 Laptop · 1366×768',
    config: base({
      userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Win32',
      webglVendor: 'Google Inc. (Intel)',
      webglRenderer:
        'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      screenWidth: 1366, screenHeight: 768, hardwareConcurrency: 4, deviceMemory: 4,
    }),
  },
  {
    id: 'mac-m1',
    name: 'macOS · Apple M1',
    config: base({
      userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'MacIntel',
      webglVendor: 'Google Inc. (Apple)',
      webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
      screenWidth: 1440, screenHeight: 900, hardwareConcurrency: 8, deviceMemory: 8,
    }),
  },
  {
    id: 'mac-m2-pro',
    name: 'macOS · Apple M2 Pro',
    config: base({
      userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'MacIntel',
      webglVendor: 'Google Inc. (Apple)',
      webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)',
      screenWidth: 1512, screenHeight: 982, hardwareConcurrency: 12, deviceMemory: 16,
    }),
  },
  {
    id: 'linux-ubuntu-intel',
    name: 'Linux · Ubuntu · Intel',
    config: base({
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Linux x86_64',
      webglVendor: 'Google Inc. (Intel)',
      webglRenderer:
        'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)',
      screenWidth: 1920, screenHeight: 1080, hardwareConcurrency: 8, deviceMemory: 8,
    }),
  },
  {
    id: 'linux-nvidia',
    name: 'Linux · NVIDIA',
    config: base({
      userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME} Safari/537.36`,
      platform: 'Linux x86_64',
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer:
        'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650/PCIe/SSE2, OpenGL 4.5.0)',
      screenWidth: 1920, screenHeight: 1080, hardwareConcurrency: 6, deviceMemory: 8,
    }),
  },
];

/** FNV-1a string hash → uint32. */
export function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG: deterministic stream from a uint32 seed. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LOCALES: Array<{ language: string; languages: string[]; timezone: string }> = [
  { language: 'en-US', languages: ['en-US', 'en'], timezone: 'America/New_York' },
  { language: 'en-US', languages: ['en-US', 'en'], timezone: 'America/Chicago' },
  { language: 'en-US', languages: ['en-US', 'en'], timezone: 'America/Los_Angeles' },
  { language: 'en-GB', languages: ['en-GB', 'en'], timezone: 'Europe/London' },
  { language: 'en-CA', languages: ['en-CA', 'en'], timezone: 'America/Toronto' },
  { language: 'en-AU', languages: ['en-AU', 'en'], timezone: 'Australia/Sydney' },
  { language: 'de-DE', languages: ['de-DE', 'de', 'en'], timezone: 'Europe/Berlin' },
  { language: 'en-SG', languages: ['en-SG', 'en'], timezone: 'Asia/Singapore' },
  { language: 'en', languages: ['en', 'bn'], timezone: 'Asia/Dhaka' },
];

const SCREENS: Array<[number, number]> = [
  [1920, 1080], [1366, 768], [1536, 864], [1440, 900],
  [2560, 1440], [1680, 1050], [1600, 900], [1280, 720],
];

/**
 * Deterministic fingerprint from a seed string. Same seed → same config
 * (stable per profile). No seed → fresh random seed.
 */
export function randomFingerprint(seed?: string): FingerprintConfig {
  const actualSeed =
    seed && seed.length > 0
      ? seed
      : `veil-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
  const rand = mulberry32(hashSeed(actualSeed));
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const preset = pick(PRESETS);
  const locale = pick(LOCALES);
  const [screenWidth, screenHeight] =
    rand() < 0.5 ? [preset.config.screenWidth, preset.config.screenHeight] : pick(SCREENS);
  return {
    ...preset.config,
    seed: actualSeed,
    language: locale.language,
    languages: [...locale.languages],
    timezone: locale.timezone,
    screenWidth,
    screenHeight,
    hardwareConcurrency: pick([4, 6, 8, 8, 12, 16]),
    deviceMemory: pick([4, 8, 8, 16]),
    maxTouchPoints: 0,
    canvasNoise: true,
    audioNoise: true,
  };
}

/** Stable default fingerprint for a profile (seed = profile id). */
export function defaultFingerprint(profileId: string): FingerprintConfig {
  return randomFingerprint(profileId || 'default');
}

/**
 * Build the page-context injection script for a fingerprint config.
 * Pure string builder; the script is self-contained (no external refs),
 * idempotent (guard flag), and embeds the numeric noise seed derived
 * from cfg.seed so canvas/audio noise is stable per profile.
 */
export function buildInjectionScript(cfg: FingerprintConfig): string {
  const noiseSeed = hashSeed(cfg.seed || 'veil');
  const embedded = JSON.stringify({ ...cfg, noiseSeed }).replace(/</g, '\\u003c');
  return `(function () {
  'use strict';
  if (window.__veilFingerprint) return;
  window.__veilFingerprint = true;
  var CFG = ${embedded};
  function def(obj, prop, value) {
    try {
      Object.defineProperty(obj, prop, { get: function () { return value; }, configurable: true, enumerable: true });
    } catch (e) { /* property may be non-configurable; leave real value */ }
  }
  // ---- navigator ----
  var nav = window.navigator;
  if (CFG.userAgent) def(nav, 'userAgent', CFG.userAgent);
  if (CFG.platform) def(nav, 'platform', CFG.platform);
  if (CFG.language) def(nav, 'language', CFG.language);
  if (CFG.languages && CFG.languages.length) def(nav, 'languages', Object.freeze(CFG.languages.slice()));
  if (CFG.hardwareConcurrency) def(nav, 'hardwareConcurrency', CFG.hardwareConcurrency);
  if (CFG.deviceMemory) def(nav, 'deviceMemory', CFG.deviceMemory);
  def(nav, 'maxTouchPoints', CFG.maxTouchPoints || 0);
  // userAgentData (Chromium): keep platform/brands consistent with UA.
  try {
    if (nav.userAgentData) {
      var uaPlatform = CFG.platform === 'Win32' ? 'Windows'
        : CFG.platform === 'MacIntel' ? 'macOS'
        : CFG.platform.indexOf('Linux') === 0 ? 'Linux' : CFG.platform;
      var uad = {
        brands: [
          { brand: 'Chromium', version: '${CHROME.split('.')[0]}' },
          { brand: 'Google Chrome', version: '${CHROME.split('.')[0]}' },
          { brand: 'Not.A/Brand', version: '24' }
        ],
        mobile: false,
        platform: uaPlatform,
        getHighEntropyValues: function (hints) {
          var out = { brands: this.brands, mobile: false, platform: uaPlatform };
          (hints || []).forEach(function (h) {
            if (h === 'architecture') out.architecture = uaPlatform === 'macOS' ? 'arm' : 'x86';
            if (h === 'bitness') out.bitness = '64';
            if (h === 'model') out.model = '';
            if (h === 'platformVersion') out.platformVersion = uaPlatform === 'Windows' ? '15.0.0' : uaPlatform === 'macOS' ? '14.0.0' : '';
            if (h === 'uaFullVersion') out.uaFullVersion = '${CHROME}';
            if (h === 'fullVersionList') out.fullVersionList = out.brands.map(function (b) { return { brand: b.brand, version: b.brand === 'Not.A/Brand' ? '24.0.0.0' : '${CHROME}' }; });
          });
          return Promise.resolve(out);
        },
        toJSON: function () { return { brands: this.brands, mobile: false, platform: uaPlatform }; }
      };
      def(nav, 'userAgentData', uad);
    }
  } catch (e) {}
  // ---- screen ----
  try {
    var scr = window.screen;
    if (CFG.screenWidth) { def(scr, 'width', CFG.screenWidth); def(scr, 'availWidth', CFG.screenWidth); }
    if (CFG.screenHeight) { def(scr, 'height', CFG.screenHeight); def(scr, 'availHeight', CFG.screenHeight - 40); }
  } catch (e) {}
  // ---- timezone (Intl + Date.getTimezoneOffset; local getters unchanged) ----
  try {
    if (CFG.timezone) {
      var OrigDTF = Intl.DateTimeFormat;
      function VeilDTF(locales, options) {
        options = Object.assign({}, options || {});
        if (!options.timeZone) options.timeZone = CFG.timezone;
        return new OrigDTF(locales, options);
      }
      VeilDTF.prototype = OrigDTF.prototype;
      VeilDTF.supportedLocalesOf = OrigDTF.supportedLocalesOf.bind(OrigDTF);
      Intl.DateTimeFormat = VeilDTF;
      var origResolved = OrigDTF.prototype.resolvedOptions;
      OrigDTF.prototype.resolvedOptions = function () {
        var r = origResolved.call(this);
        if (!r.timeZone || r.timeZone === undefined) r.timeZone = CFG.timezone;
        return r;
      };
      // Offset of CFG.timezone at a given date, via Intl parts.
      function tzOffsetMinutes(date) {
        try {
          var parts = new OrigDTF('en-US', { timeZone: CFG.timezone, hourCycle: 'h23',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(date);
          var p = {};
          parts.forEach(function (x) { p[x.type] = x.value; });
          var asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
          return Math.round((date.getTime() - asUTC) / 60000);
        } catch (e) { return null; }
      }
      var origGetOffset = Date.prototype.getTimezoneOffset;
      Date.prototype.getTimezoneOffset = function () {
        var v = tzOffsetMinutes(this);
        return v === null ? origGetOffset.call(this) : v;
      };
    }
  } catch (e) {}
  // ---- seeded noise helpers ----
  function noiseAt(index) {
    var x = (CFG.noiseSeed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
    x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13;
    return (x >>> 0) / 4294967296; // [0,1)
  }
  // ---- canvas noise ----
  if (CFG.canvasNoise) {
    try {
      var origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
      function noisyCopy(canvas) {
        var copy = document.createElement('canvas');
        copy.width = canvas.width; copy.height = canvas.height;
        var ctx = copy.getContext('2d');
        ctx.drawImage(canvas, 0, 0);
        try {
          var img = origGetImageData.call(ctx, 0, 0, copy.width, copy.height);
          var d = img.data;
          for (var i = 0; i < d.length; i += 4) {
            var n = noiseAt(i >> 2);
            if (n < 0.08) { d[i] = Math.max(0, Math.min(255, d[i] + (n < 0.04 ? 1 : -1))); }
            if (n > 0.92) { d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + (n > 0.96 ? 1 : -1))); }
          }
          ctx.putImageData(img, 0, 0);
        } catch (e) { /* tainted canvas: return plain copy */ }
        return copy;
      }
      var origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function () {
        try { return origToDataURL.apply(noisyCopy(this), arguments); }
        catch (e) { return origToDataURL.apply(this, arguments); }
      };
      var origToBlob = HTMLCanvasElement.prototype.toBlob;
      if (origToBlob) {
        HTMLCanvasElement.prototype.toBlob = function () {
          try { return origToBlob.apply(noisyCopy(this), arguments); }
          catch (e) { return origToBlob.apply(this, arguments); }
        };
      }
      CanvasRenderingContext2D.prototype.getImageData = function () {
        var img = origGetImageData.apply(this, arguments);
        try {
          var d = img.data;
          for (var i = 0; i < d.length; i += 4) {
            var n = noiseAt(i >> 2);
            if (n < 0.08) d[i] = Math.max(0, Math.min(255, d[i] + (n < 0.04 ? 1 : -1)));
          }
        } catch (e) {}
        return img;
      };
    } catch (e) {}
  }
  // ---- WebGL vendor/renderer (37445/37446); extensions untouched ----
  if (CFG.webglVendor || CFG.webglRenderer) {
    try {
      var patchGL = function (proto) {
        if (!proto || !proto.getParameter) return;
        var orig = proto.getParameter;
        proto.getParameter = function (p) {
          if (p === 37445 && CFG.webglVendor) return CFG.webglVendor;
          if (p === 37446 && CFG.webglRenderer) return CFG.webglRenderer;
          return orig.call(this, p);
        };
      };
      if (window.WebGLRenderingContext) patchGL(WebGLRenderingContext.prototype);
      if (window.WebGL2RenderingContext) patchGL(WebGL2RenderingContext.prototype);
    } catch (e) {}
  }
  // ---- audio noise ----
  if (CFG.audioNoise) {
    try {
      var origGetChannelData = AudioBuffer.prototype.getChannelData;
      var cache = new WeakMap();
      AudioBuffer.prototype.getChannelData = function (channel) {
        var data = origGetChannelData.call(this, channel);
        var key = channel || 0;
        var perBuffer = cache.get(this);
        if (!perBuffer) { perBuffer = {}; cache.set(this, perBuffer); }
        if (!perBuffer[key]) {
          var copy = new Float32Array(data);
          for (var i = 0; i < copy.length; i += 100) {
            copy[i] += (noiseAt(i) - 0.5) * 1e-7;
          }
          perBuffer[key] = copy;
        }
        return perBuffer[key];
      };
      if (window.AnalyserNode) {
        var origFloat = AnalyserNode.prototype.getFloatFrequencyData;
        AnalyserNode.prototype.getFloatFrequencyData = function (array) {
          origFloat.call(this, array);
          for (var i = 0; i < array.length; i += 10) {
            array[i] += (noiseAt(i) - 0.5) * 1e-4;
          }
        };
      }
    } catch (e) {}
  }
})();`;
}
