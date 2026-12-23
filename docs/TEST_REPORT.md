# Veil Browser — Automated Test Report

> **Status: VERIFIED RUN — 2026-12-23.** Results below are from an actual run
> in the build environment, not expected values.

## Run metadata

| Field | Value |
|---|---|
| Date | 2026-12-23 |
| Version | 0.1.0 |
| OS | Linux x86_64 (build environment); Windows packaging via electron-builder + GitHub Actions |
| Node / npm | v24.22.1 / 10.9.4 |
| Electron / Chromium | Electron 37 / Chromium 138.0.7204.251 (shown in app UI) |
| Commands | `npm run typecheck`, `npm test`, `npm run build`, headless smoke, `npm run dist:win`, `electron-builder --win zip` |

## Typecheck — PASS
`npm run typecheck` (main + renderer, strict): **0 errors**. One initial error
(preload missing DOM lib) was found and fixed during integration.

## Unit & integration tests (`npm test`, Vitest) — PASS
```
Test Files  7 passed (7)
     Tests  174 passed (174)
```
| File | Tests | Covers |
|---|---|---|
| tests/url.test.ts | 32 | URL/search normalization, dangerous schemes, third-party |
| tests/proxy.test.ts | 26 | Proxy rules, validation, full fail-closed matrix |
| tests/privacy.test.ts | 22 | Tracker matching (134 domains), fingerprint guard, DNT |
| tests/integration.test.ts | 20 | License limits, partition isolation, proxy+privacy combos |
| tests/store.test.ts | 19 | Profile helpers, history pruning, bookmark dedupe |
| tests/license.test.ts | 13 | Ed25519 valid/expired/tampered/wrong-key, free=2 premium=10 |

## Build — PASS
`npm run build`: Vite renderer (267 kB JS, 81.6 kB gzip) + TypeScript main, 0 errors.

## Runtime smoke — PASS
Headless launch under Xvfb with `VEIL_SMOKE=1`:
`VEIL_SMOKE_OK title=Veil Browser bridge=object` — renderer loaded, preload
bridge present, screenshot in `docs/smoke-screenshot.png`, default profile
persisted, clean exit 0. Agent-level runtime checks also passed: proxy
session manager 18/18 against local HTTP CONNECT / SOCKS5 servers (auth, 407,
fail-closed, tracker block, DNT, third-party Set-Cookie strip, permissions);
profile store corrupt-file recovery + no-plaintext-password checks.

## Packaging
- Windows NSIS installer: could not complete in this Linux environment
  (electron-builder needs Wine for NSIS on Linux; not installed). The included
  `.github/workflows/build-windows.yml` builds NSIS + portable on
  `windows-latest` natively.
- Windows portable zip (`electron-builder --win zip --x64`): built here,
  contains `Veil Browser.exe` (x64).
- Builds are unsigned; SmartScreen will warn. See INSTALL.md.

## Not yet verified (honest list)
- Running the exe on real Windows 10/11 (no Windows host here): install,
  first run, proxy auth, safeStorage/DPAPI round-trip need a manual pass.
- Auto-update not implemented (no update server).
- Permission "ask" currently denies (no prompt UI yet).
- Long-session memory soak test.
