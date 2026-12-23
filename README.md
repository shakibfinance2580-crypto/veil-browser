# Veil Browser

**One browser. Multiple profiles. More control.**

Veil is a privacy-focused desktop web browser for Windows 10/11 (64-bit), with
Linux and macOS builds possible from the same codebase. It is built on
Electron 37 (Chromium engine), TypeScript, and React.

> **Status: version 0.1.0, early release.** Read
> [Known Limitations](docs/KNOWN_LIMITATIONS.md) before relying on Veil for
> sensitive work. Test results are recorded in
> [docs/TEST_REPORT.md](docs/TEST_REPORT.md) only after a real test run.

## What Veil does

- **Isolated profiles.** Each profile gets its own Electron session partition
  (`persist:veil-<profileId>`), so cookies, cache, localStorage, and IndexedDB
  are physically separated on disk — not just hidden in the UI. History,
  bookmarks, and downloads are stored per profile. Each profile has its own
  name, icon, color, privacy configuration, proxy settings, User-Agent, and
  download folder.
- **Privacy Control Center.** Per-profile controls for canvas fingerprinting,
  WebGL, WebRTC leak protection, third-party cookies, tracker blocking,
  Do Not Track, JavaScript, HTTPS-only mode, Secure DNS (DNS-over-HTTPS),
  custom User-Agent, and website permissions. See
  [Architecture](docs/ARCHITECTURE.md) for how each control is enforced and
  where its limits are.
- **Per-profile proxy with fail-closed mode.** HTTP, HTTPS, and SOCKS5 proxies
  with optional authentication, a real connection test (TCP / HTTP CONNECT /
  SOCKS5 handshake), and status reporting. With *proxy-only* mode enabled, an
  unreachable proxy blocks navigation instead of silently falling back to a
  direct connection.
- **Full desktop browser UI.** Tab bar, address/search bar, navigation
  controls, profile switcher, bookmark manager, download manager (progress,
  pause/resume/cancel where the server supports it), history manager, privacy
  and engine indicators, dark/light themes, keyboard shortcuts, and multiple
  windows.
- **No telemetry.** Veil sends no analytics, crash reports, or usage data.
  Everything is stored locally. See the [Privacy Policy](docs/PRIVACY_POLICY.md).

## Engine: Chromium only (and why)

Veil runs on **Chromium only**, via Electron's `WebContentsView`. The engine
indicator in the UI says "Chromium" because that is the truth.

A dual Chromium + Gecko (Firefox engine) browser was evaluated and rejected
as not technically feasible to embed today:

- **GeckoView is Android-only.** Mozilla's embeddable Gecko runtime targets
  Android; there is no supported desktop embedding.
- **XULRunner and the old Gecko embedding APIs were removed years ago.**
  There is no maintained, supported way to embed desktop Gecko in a
  third-party application.
- **Forking Firefox** (the LibreWolf/Waterfox route) is a different product:
  it means maintaining a full Firefox fork, tracking Mozilla's release train
  and security patches indefinitely, and giving up the Electron/TypeScript
  architecture entirely.

Rather than ship a fake engine selector, Veil ships one real engine. If you
need Gecko, use Firefox or a Firefox fork alongside Veil.

## Free and Premium

| | Free | Premium |
|---|---|---|
| Profiles | 2 | 10 |
| Privacy controls | Essential set | Full set, per profile |
| Proxy (incl. fail-closed) | Yes | Yes |
| Customization | Standard | Expanded |

Premium is unlocked with an **Ed25519-signed license token**, verified in the
main process against an embedded public key. There is no editable local flag:
editing Veil's data files cannot grant Premium, because the entitlement is
derived from the cryptographic signature, not stored as a boolean. The
signing (private) key is held server-side by the licensor; the public
licensing/purchase server is **not yet live**, so Premium keys cannot be
purchased yet. The free tier is fully functional without one.

## Build from source

Requirements: Node.js 24 (or a current LTS), npm.

```bash
npm install        # install dependencies (downloads Electron)
npm run build      # build renderer (Vite) + main process (TypeScript)
npm start          # build and launch
npm test           # run the Vitest unit/integration suite
npm run typecheck  # type-check main and renderer
```

Package installers:

```bash
npm run dist:win    # Windows x64 NSIS installer + portable .exe (electron-builder)
npm run dist:linux  # Linux x64 AppImage
```

The Windows build is also produced by CI: the
`.github/workflows/build-windows.yml` GitHub Actions workflow runs on
`windows-latest`, executes `npm ci`, runs the tests, builds with
`npm run dist:win`, and uploads the installer and portable executable as
artifacts. Building the Windows installer on the actual target OS (via CI) is
the recommended path; cross-building from Linux/macOS may require Wine and is
not the supported route.

Current builds are **unsigned** — see the SmartScreen note in
[docs/INSTALL.md](docs/INSTALL.md).

## Documentation

- [Installation guide](docs/INSTALL.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Privacy policy](docs/PRIVACY_POLICY.md)
- [Security audit](docs/SECURITY_AUDIT.md)
- [Known limitations](docs/KNOWN_LIMITATIONS.md)
- [Test report](docs/TEST_REPORT.md)

## License

MIT (application code). Chromium and Electron are subject to their own
licenses.
