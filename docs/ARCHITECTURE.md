# Veil Browser — Architecture

Veil is an Electron 37 application: Chromium renders web content, TypeScript
implements the main process and core logic, and React 19 implements the
browser UI. There is exactly one browsing engine — Chromium. Gecko is not
integrated (GeckoView is Android-only, XULRunner/legacy embedding APIs were
removed, and a Firefox fork would be a different product); Veil does not ship
a fake engine selector.

## Process model

```mermaid
flowchart TB
    subgraph Main["Main process (Node, TypeScript)"]
        M[main.ts<br/>windows, tabs, IPC handlers,<br/>shortcuts, history, license]
        PS[profileStore.ts<br/>veil-data.json + safeStorage]
        SM[sessionManager.ts<br/>privacy + proxy per session]
        DM[downloadManager.ts<br/>will-download, pause/resume/cancel]
        CORE[core modules<br/>url · proxy · license · privacy · store]
        M --> PS & SM & DM & CORE
    end

    subgraph UI["UI renderer (sandboxed, contextIsolation)"]
        R[React app<br/>tab bar, toolbar, panels]
        PRE[preload.ts<br/>contextBridge: window.veil]
        R --- PRE
    end

    subgraph Tabs["Web contents (one WebContentsView per tab, sandboxed)"]
        T1[Tab · Profile A<br/>partition persist:veil-A]
        T2[Tab · Profile B<br/>partition persist:veil-B]
    end

    PRE <-->|"IPC allowlist (veil:*)<br/>state pushed on veil:state"| M
    M -->|positions views,<br/>navigation commands| T1 & T2
    SM -->|webRequest filters, proxy,<br/>permissions, UA| T1 & T2
    DM -->|download events| T1 & T2
```

Key properties:

- **UI renderer** has no Node access. It talks to main only through the typed
  `window.veil` bridge (`VeilApi` in `src/shared/types.ts`), exposed by
  `preload.ts` via `contextBridge`. Main pushes the full `AppState` on the
  `veil:state` channel after any change; the renderer is a view over that
  state, not a second source of truth.
- **Web content** runs in `WebContentsView`s owned and positioned by the main
  process (the renderer reports its toolbar height via `veil:setChromeHeight`
  so main can lay out the active view). Pages receive no Veil bridge at all.
- **Core modules** (`src/core/`) are pure, Electron-free TypeScript — URL
  normalization, proxy-rule construction/validation, Ed25519 license
  verification, tracker matching/fingerprint-guard script generation, profile
  record helpers — so they are unit-testable under Vitest without launching
  Electron.

## Profile isolation

Each profile maps to an Electron session partition named
`persist:veil-<profileId>`. Chromium stores that partition's cookies, HTTP
cache, localStorage, IndexedDB, and service-worker data in its own on-disk
directory under `userData`. Isolation is therefore enforced by Chromium's
storage layer, not by UI bookkeeping: profile B physically cannot read
profile A's cookies.

Data Veil manages itself — history, bookmarks, download records, profile
settings, theme, license token — lives in `veil-data.json` in `userData`,
keyed by `profileId`. Proxy passwords are encrypted with `safeStorage`
(DPAPI on Windows) before persisting and are never sent back to the renderer.

Deleting a profile clears its session partition data (cookies/cache/storage)
and removes its records from the JSON store.

## How each privacy control is enforced

All controls are **per profile**, stored in `PrivacyConfig`, and applied to
that profile's session by `sessionManager.ts`. Honest limits are summarized
here and detailed in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

| Control | Enforcement | Limit |
|---|---|---|
| Canvas fingerprinting | Guard script injected into the page main world adds small per-session noise to canvas readback (`toDataURL`/`getImageData` paths) | Defeats exact-hash fingerprinting; statistical fingerprinting may still work |
| WebGL | Same guard normalizes/spoofs common WebGL vendor/renderer parameters | Full GPU capability profile is not hidden |
| WebRTC leak protection | Restrictive IP-handling policy on the web contents (non-host/proxied candidates only) | Applied at tab creation; reopen tabs after toggling; can break P2P apps |
| Third-party cookies | `webRequest` response filter strips `Set-Cookie` when the response origin is third-party relative to the page (registrable-domain comparison) | Domain comparison approximates the Public Suffix List; may break federated login |
| Tracking protection | `webRequest` request filter cancels requests to domains in the bundled tracker list; blocked count reported per profile | Curated subset, **not** full EasyList/EasyPrivacy; not auto-updated; no cosmetic filtering |
| Do Not Track | `DNT: 1` request header added via `webRequest` | Voluntary for sites; mostly ignored |
| JavaScript | `webPreferences.javascript` set per tab from profile config | Applies to newly created tabs |
| HTTPS-only | Navigation/request handling upgrades or blocks plain HTTP | HTTP-only sites fail to load |
| Secure DNS | Chromium DoH configuration (`off` / `automatic` / `secure` + template URL) | Resolver behavior is outside Veil's control |
| Custom User-Agent | Session/web-contents UA override per profile (empty = default Chromium UA) | UA is only one fingerprinting signal |
| Permissions | Session permission handler answers media/geolocation/notifications/etc. from per-profile `allow`/`deny`/`ask` policy | "Ask" UX is basic in 0.1.0 |

## Proxy design (fail-closed)

Per profile, `ProxyConfig` (HTTP / HTTPS / SOCKS5, host, port, optional
auth, bypass list, `proxyOnly`) is translated by `src/core/proxy.ts` into
Chromium proxy rules and applied with `session.setProxy`. Proxy
authentication is answered by main from the decrypted credentials; the
renderer never sees the password again.

- **Connection test** is real: `testProxyConnection` opens a TCP connection
  and performs an HTTP CONNECT or SOCKS5 handshake, reporting success/failure
  and latency-relevant errors to the UI (`proxyStatus` in `AppState`).
- **Fail-closed:** when `proxyOnly` is on and the proxy is unreachable, the
  session proxy is pointed at a dead local endpoint so requests fail instead
  of going direct, and navigation surfaces an error state. Veil never
  silently falls back to a direct connection in this mode.
- DNS for proxied requests is resolved through the proxy (HTTP CONNECT /
  SOCKS5 remote DNS) as Chromium handles it; Veil cannot control DNS leaks
  from other applications on the machine.

## Premium entitlement

`src/core/license.ts` verifies an Ed25519-signed license token against an
embedded public key and derives the entitlement (free: 2 profiles; premium:
10). Verification is offline, in the main process; profile creation checks
`canCreateProfile(count, entitlement)` in main, so UI tampering or editing
`veil-data.json` cannot raise the limit. The private signing key lives only
on the licensor's server; the public licensing server is not yet live.

## Downloads

`downloadManager.ts` hooks each session's `will-download` event, directs
files to the profile's download folder (or the OS Downloads folder), tracks
progress/state per profile, and exposes pause/resume/cancel/open/
show-in-folder through IPC. Pause/resume ultimately depend on server support
for range requests.

## Security posture (summary)

`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` for UI
and web contents; explicit IPC allowlist; external URLs restricted to
`http`/`https`/`mailto`; Chromium TLS validation with **no bypass**;
`safeStorage`-encrypted proxy credentials; no telemetry. Residual risks
(unsigned builds, no auto-update in 0.1.0, Chromium CVE cadence, license-key
rotation) are documented in [SECURITY_AUDIT.md](SECURITY_AUDIT.md).

## Build and packaging

- Renderer: Vite → `dist/renderer/`; main/core/shared: `tsc` → `dist/`.
- Packaging: electron-builder — Windows NSIS installer + portable `.exe`
  (x64), Linux AppImage, macOS DMG (config present; Windows is the primary
  target).
- CI: `.github/workflows/build-windows.yml` on `windows-latest` runs
  `npm ci`, tests, `npm run dist:win`, and uploads artifacts.
- Tests: Vitest unit/integration tests over `src/core/` plus integration
  checks (profile limits, proxy fail-closed logic, license, partition
  naming). Results are recorded in [TEST_REPORT.md](TEST_REPORT.md) only
  after a real run.
