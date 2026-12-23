# Veil Browser — Known Limitations

Version 0.1.0. This list is deliberately honest: if something is partial,
approximate, or missing, it is written here rather than hidden.

## Engine

- **Chromium only. No Gecko/Firefox engine, and no dual-engine selector.**
  Embedding Gecko in a desktop application is not practically feasible today:
  GeckoView is Android-only, XULRunner and the legacy Gecko embedding APIs
  were removed years ago, and shipping a forked Firefox would be a different
  product with its own maintenance burden. The engine indicator in the UI
  truthfully shows "Chromium". Sites that behave differently in Firefox will
  behave as they do in Chromium.
- Veil inherits Chromium's web-platform behavior, including its fingerprinting
  surface. Privacy controls mitigate; they do not make Veil equivalent to
  Tor Browser or Firefox with resist-fingerprinting.

## Privacy controls — real, but bounded

- **Canvas fingerprinting protection** adds small per-session noise to canvas
  readback. This defeats naive exact-hash fingerprinting; a determined
  fingerprinter using statistical techniques may still distinguish you, and
  noise can very rarely affect legitimate canvas-heavy sites.
- **WebGL protection** spoofs/normalizes common WebGL parameters. It does not
  hide the full GPU capability profile, and disabling WebGL entirely is not
  currently offered as a separate toggle.
- **WebRTC protection** restricts ICE candidate exposure (non-host / proxied
  candidates) to prevent local/public IP leaks. The policy is applied when a
  tab's web contents are created; changing it may require reopening tabs to
  take full effect, and it can break some peer-to-peer web apps.
- **Third-party cookie blocking** strips `Set-Cookie` from cross-site
  responses at the network layer. Registrable-domain comparison is an
  approximation (not the full Public Suffix List), so edge cases on
  multi-level public suffixes (e.g. `*.github.io`) may be classified
  imperfectly. Some federated-login flows that depend on third-party cookies
  will break — that is the intended trade-off, and the toggle can be turned
  off per profile.
- **Tracking protection** uses a **curated subset** of known tracker domains
  bundled with the app — it is **not** the full EasyList/EasyPrivacy lists and
  is not auto-updated. It will miss trackers that a full list would catch.
  There is no cosmetic filtering (no hiding of ad placeholders) and no
  per-site allowlist UI yet.
- **Do Not Track** sends the `DNT: 1` header. Honoring it is voluntary for
  websites; most ignore it. It is included for completeness, not as a
  meaningful shield.
- **JavaScript toggle** applies per profile and takes effect for newly
  created tabs; already-open tabs keep their previous setting until reopened.
- **Secure DNS** relies on Chromium's DNS-over-HTTPS support. In "automatic"
  mode the resolver choice follows Chromium defaults; in "secure" mode you
  supply the DoH template URL. A misconfigured DoH server can break name
  resolution — Veil reports the setting as configured, it cannot guarantee
  the resolver's behavior.
- **HTTPS-only mode** upgrades/blocks plain-HTTP navigation; sites without
  HTTPS will fail to load while it is on.
- **Permissions** (media, geolocation, notifications, etc.) are enforced via
  Chromium's permission handler per profile. "Ask" prompts are basic in this
  version.

## Proxy

- Proxy support covers HTTP, HTTPS (CONNECT), and SOCKS5, with username/
  password authentication. SOCKS4, PAC files, and per-site proxy rules are
  not supported. A simple bypass list (default `<local>`) is supported.
- The connection test performs a real TCP connect plus HTTP CONNECT or SOCKS5
  handshake. It proves reachability at test time; it cannot guarantee the
  proxy stays up, and a proxy can still fail mid-session. In proxy-only
  (fail-closed) mode, failure blocks navigation rather than falling back to
  a direct connection — including DNS, which is resolved through the proxy
  for SOCKS5/HTTP CONNECT; if your proxy setup leaks DNS outside Chromium's
  control (e.g. system-level tools), Veil cannot prevent that.
- Proxy passwords are encrypted with Electron `safeStorage` (DPAPI on
  Windows). If the OS keystore is unavailable, Veil must not fall back to
  plaintext; in that case saving credentials can fail rather than degrade
  silently.

## Profiles and data

- Free tier: **2 profiles**. Premium: **10 profiles**. These limits are
  enforced in the main process against the verified license entitlement.
- Profile isolation is at the Chromium session-partition level (separate
  cookies/cache/storage on disk). It is **not** OS-level isolation: all
  profiles run as your Windows user, and malware running as you can read all
  of them.
- History, bookmarks, and download records are stored in a local JSON file
  (`veil-data.json`), not an encrypted database. Anyone with access to your
  Windows account can read them.
- No sync. Profiles do not roam between machines; there is no cloud account.
- No password manager / autofill vault in this version. Chromium's built-in
  credential prompts are not exposed as a Veil feature.

## Premium / licensing

- Premium is verified offline via an Ed25519-signed license token. The
  **public licensing/purchase server is not yet live**, so Premium cannot be
  bought yet; the activation UI exists and verifies real signatures, but
  there is currently no public way to obtain a key.
- License tokens are bearer tokens: anyone holding your token can activate
  with it until it expires. There is no online revocation check (that is the
  trade-off of offline, no-telemetry activation).

## Distribution and updates

- **Builds are unsigned.** Windows SmartScreen will warn on install/run.
  See [INSTALL.md](INSTALL.md).
- **No automatic updates in 0.1.0.** Users must manually download/build new
  versions. This matters for security: Chromium CVEs are patched by updating
  Electron, and an out-of-date Veil is an out-of-date Chromium.
- Linux and macOS packages can be built from source but are not the primary
  tested target for 0.1.0; expect rough edges (e.g. `safeStorage` behavior
  differs by platform keystore).

## Browser features not (yet) present

- No extension support (Chrome Web Store extensions do not run in Electron).
- No built-in ad-blocker beyond the tracker-domain subset described above.
- Download pause/resume depends on server support for range requests; some
  downloads can only be cancelled and restarted.
- No tab groups, no vertical tabs, no reader mode, no split view.
- Printing uses Chromium defaults; no custom print UI.
- Accessibility has not had a dedicated audit yet.

## Performance

- Each tab is a separate Chromium renderer process; many tabs across several
  profiles will use substantial RAM, as with any Chromium browser. There is
  no tab-sleep/discarding feature in 0.1.0.
