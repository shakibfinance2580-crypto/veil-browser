# Veil v0.3 — AdsPower-style upgrade (owner request 2026-12-23)

Goal: anti-detect multi-account profile manager like AdsPower, honestly implemented.
No fake fingerprint claims: document what Chromium/Electron can and cannot spoof.

## New types (src/shared/types.ts, backward-compatible optional fields)
```ts
export interface FingerprintConfig {
  seed: string;                 // stable per profile, drives noise
  userAgent: string;            // '' = default
  platform: string;             // navigator.platform e.g. Win32 / MacIntel / Linux x86_64
  language: string;             // e.g. en-US
  languages: string[];          // navigator.languages
  timezone: string;             // IANA e.g. Asia/Dhaka (Intl spoof via injection)
  screenWidth: number; screenHeight: number;
  hardwareConcurrency: number;  // navigator.hardwareConcurrency
  deviceMemory: number;         // navigator.deviceMemory (GB)
  maxTouchPoints: number;
  canvasNoise: boolean;
  webglVendor: string; webglRenderer: string; // '' = real
  audioNoise: boolean;
}
export interface Profile { /* existing + */
  group?: string; tags?: string[]; notes?: string;
  fingerprint?: FingerprintConfig;
  lastOpenedAt?: number; startupUrl?: string;
}
export interface ApiServerStatus { enabled: boolean; port: number; token: string; }
```
AppState += apiServer: ApiServerStatus
VeilApi += batchCreateProfiles(count, prefix, group?), duplicateProfile(id),
  exportCookies(profileId): Promise<{ok, json?, error?}>,
  importCookies(profileId, json): Promise<{ok, imported, error?}>,
  setApiServer(enabled): Promise<ApiServerStatus>,
  regenerateFingerprint(profileId): Promise<void>

## Fingerprint injection (main/sessionManager.ts + core/fingerprint.ts)
- core/fingerprint.ts: presets (Windows/Mac/Linux UA+platform+WebGL combos),
  randomFingerprint(seed), buildInjectionScript(cfg): string — page-context script
  overriding navigator props, screen, Intl timezone, canvas toDataURL/getImageData
  seeded noise, WebGL getParameter vendor/renderer, AudioContext noise.
  Pure functions, unit-tested (script contains overrides; deterministic per seed).
- sessionManager: on each webContents dom-ready / did-start-navigation inject via
  executeJavaScript in main world? Electron: use webContents.executeJavaScript —
  note race limitation honestly (early scripts may see real values); also set
  session UA + Accept-Language header from fingerprint. Emulation: screen size via
  webContents.setSize? No — window size only; document.
- Existing privacy canvas/webgl toggles remain; fingerprint config takes precedence when set.

## Profile manager UI (renderer)
- Profiles panel becomes AdsPower-style table: search, group filter, columns
  name/group/tags/proxy/fingerprint summary/last opened, actions open/edit/duplicate/delete,
  batch create dialog, cookie export (download json) / import (paste/file), notes+tags+group editing,
  fingerprint editor (preset picker, regenerate, fields), API server card in Settings
  (enable toggle, port, token copy, endpoint docs snippet).
- Keep existing design system; no dead buttons.

## Local automation API (main/apiServer.ts)
- http server 127.0.0.1:50325 only, Bearer token (persisted, regenerated on demand),
  endpoints: GET /api/v1/status, GET /api/v1/profile/list,
  POST /api/v1/profile/create {name,group}, POST /api/v1/profile/start {id,url?},
  POST /api/v1/profile/stop {id} (close its tabs), GET /api/v1/profile/:id/cookies.
  JSON responses, 401 without token. Start/stop from settings, off by default.
  Wire through callbacks into main.ts (no circular imports: apiServer takes handlers object).

## Store migration (core/store.ts / profileStore)
- Old profiles get default fingerprint (seed=profile id), group 'Default', tags [].
- API token persisted in app settings file (not in profile export).

## Tests
- tests/fingerprint.test.ts: presets valid, deterministic noise seed, script overrides present,
  timezone/language/screen values embedded, no syntax error (new Function parse).
- tests/apiServer.test.ts: auth 401, status/list with token (handlers stubbed), create validation.
- Existing 174 tests must still pass. Version bump 0.3.0, portable zip rebuild, push to GitHub.
