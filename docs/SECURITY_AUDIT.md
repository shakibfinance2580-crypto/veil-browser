# Veil Browser — Security Audit

Version 0.1.0 · Audit basis: design/contract review of the shipped
architecture (`docs/CONTRACT.md`, `src/shared/types.ts`) plus the controls
implemented in the main process. This is a self-audit by the development
team, **not** an independent third-party penetration test. Findings that
depend on a real test run are marked pending verification in
[TEST_REPORT.md](TEST_REPORT.md).

## Threat model

**In scope**

- Malicious or compromised websites attempting to: escape the renderer,
  access local files/Node APIs, track the user across profiles, leak the
  user's IP around a configured proxy, or fingerprint the device.
- Network attackers: TLS interception, DNS spoofing, proxy bypass.
- A curious local user of the same machine (different Windows account)
  reading another account's Veil data.
- License forgery: obtaining Premium without a valid signed token.

**Out of scope**

- Malware already running as the same Windows user (it can read profile data
  and keystrokes regardless of browser design).
- Physical access to an unlocked machine.
- Anonymity against a global network observer — Veil is not Tor.
- The security of websites themselves, or of a proxy the user chooses.

## Controls in place

### Process and renderer isolation

- The UI renderer and every web-content view run with
  `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- Web pages get **no** preload bridge to Veil internals. The only preload is
  for Veil's own UI, exposing a narrow, typed `window.veil` API
  (`VeilApi` in `src/shared/types.ts`) via `contextBridge`.
- Each tab is a separate `WebContentsView`/renderer process; a crashed or
  compromised tab does not share a process with the browser UI.

### IPC surface

- IPC is an explicit allowlist of channels (`veil:getState`,
  `veil:navigate`, `veil:createProfile`, `veil:setProxy`,
  `veil:activateLicense`, … — full list in `docs/CONTRACT.md`). There is no
  generic "run this" or filesystem channel.
- Main-process handlers treat renderer input as untrusted: profile patches
  are sanitized, proxy configs validated, URLs normalized, and profile-count
  limits enforced in main — not merely hidden in the UI.
- Proxy passwords travel renderer → main once, are encrypted before
  persistence, and are **never returned to the renderer** (only a
  `hasPassword` boolean is exposed).

### Navigation and external URLs

- Address-bar input is normalized to a URL or a DuckDuckGo search.
- External (OS-level) opening is restricted to an allowlist of schemes
  (`http`, `https`, `mailto`); `file:`, custom protocol handlers, and other
  schemes are not handed to the OS from web content.
- HTTPS-only mode is available per profile.

### TLS

- Chromium's certificate validation is used as-is. **There is no TLS bypass**:
  no `ignore-certificate-errors`, no custom `certificate-error` handler that
  accepts invalid certificates. Certificate errors surface to the user as
  load failures.
- Secure DNS (DoH) can be configured per profile to reduce DNS spoofing/
  observation by the local network.

### Credential and data storage

- Proxy passwords are encrypted with Electron `safeStorage` (DPAPI on
  Windows, bound to the Windows user account) before being written to disk.
  No plaintext credential storage; if `safeStorage` is unavailable, saving
  must fail rather than degrade to plaintext.
- Profile site data is isolated per Chromium session partition
  (`persist:veil-<profileId>`): separate cookie jars, caches, and web
  storage on disk. Deleting a profile clears its partition data and its
  history/bookmark/download records.
- No sensitive values (passwords, license tokens, full URLs with query
  strings) are written to logs by design.

### Proxy fail-closed

- With proxy-only mode enabled, an unreachable proxy causes the session proxy
  to point at a dead local endpoint and navigation to be blocked with an
  error state. Veil **never silently falls back to a direct connection** in
  this mode. Proxy health is established with a real connection test
  (TCP + HTTP CONNECT / SOCKS5 handshake), not assumed.

### Premium entitlement

- Entitlement derives from an **Ed25519 signature** over the license payload,
  verified in the main process against an embedded public key
  (`src/core/license.ts`). There is no editable local "isPremium" flag;
  tampering with `veil-data.json` cannot forge a signature.
- The private signing key is held server-side by the licensor and is not
  present in the application or repository. The public licensing server is
  not yet live (see [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md)).

### Privacy enforcement points

- Tracker blocking and third-party-cookie stripping are enforced at the
  session network layer (`webRequest`), not by page cooperation.
- Fingerprint guard (canvas/WebGL) is injected into the page main world;
  it is a mitigation, not a guarantee (see limitations).
- WebRTC IP-handling policy restricts host-candidate exposure when enabled.
- Per-profile permission handler gates media/geolocation/notifications/etc.

## Residual risks and open items

1. **Unsigned builds.** Installers/portable builds are not code-signed, so
   SmartScreen warns and users cannot cryptographically verify the publisher.
   A tampered download would not be detected by Windows. Mitigation today:
   obtain builds only from the official repo/CI artifacts and verify SHA-256
   checksums when provided. Code signing is the top distribution priority.
2. **No automatic updates (0.1.0).** Security fixes — especially Chromium/
   Electron CVEs — only reach users who manually update. Electron tracks
   Chromium closely; Veil must ship frequent rebuilds on new Electron
   versions and users must install them. A signed auto-update channel is
   required before calling Veil production-hardened.
3. **Electron/Chromium CVE cadence.** Veil's security is bounded by the
   bundled Chromium version. Pinning an old Electron for stability would
   silently accumulate known vulnerabilities; the project policy is to
   update Electron promptly and note the Chromium version in release notes
   (also visible in Veil's About/diagnostics).
4. **License public-key rotation.** If the embedded Ed25519 public key ever
   needs rotation (key compromise, algorithm migration), already-issued
   tokens signed under the old key must be handled: ship a build trusting
   both keys during a transition window, then drop the old key. A compromised
   **private** key would let anyone mint Premium tokens until a build with a
   new public key is installed — Premium is a feature gate, not a security
   boundary for user data, so impact is limited to licensing revenue.
5. **Local data is not encrypted at rest** beyond OS account protections and
   `safeStorage` for proxy passwords. History/bookmarks JSON and Chromium
   profile storage are readable by any process running as the user.
   Full-disk encryption (BitLocker) is recommended.
6. **Fingerprinting mitigations are partial** (canvas noise, WebGL parameter
   normalization, UA override). A motivated fingerprinter can likely still
   distinguish a Veil user; Veil does not claim Tor-Browser-grade uniformity.
7. **Tracker blocklist is a curated subset**, not EasyList/EasyPrivacy, and
   is not auto-updated; coverage will lag the tracking ecosystem.
8. **No independent audit yet.** This document is a self-assessment. An
   external review of the IPC surface, proxy fail-closed behavior, and
   license verification is recommended before a 1.0 release.
9. **Supply chain.** Veil depends on Electron, React, Vite, and
   electron-builder from npm. Lockfile-pinned installs (`npm ci` in CI)
   reduce, but do not eliminate, dependency-compromise risk.

## Verification status

Controls above describe the implemented design. Empirical verification
(test suite results, smoke test, proxy-failure behavior) is recorded in
[TEST_REPORT.md](TEST_REPORT.md) after each real run; until an entry appears
there, treat the corresponding claim as **pending verification**.
