# Veil Browser — Privacy Policy

_Last updated: 2026-12-23. Applies to Veil Browser version 0.1.0._

Veil is designed so that there is very little to write in a privacy policy:
the browser collects nothing about you.

## What Veil collects

**Nothing.** Veil contains no telemetry, no analytics, no crash reporting,
no advertising identifiers, and no usage tracking. The application makes no
network connections of its own except:

1. Connections **you** initiate by browsing (loading pages, downloads).
2. A proxy connection test, only when you click "Test" in the Proxy Manager.
3. DNS-over-HTTPS lookups to the resolver **you** configure, if you enable
   Secure DNS (see below).

There is no Veil account, no sign-in, and no server that receives your
browsing data.

## What is stored, and where

All data stays on your device, in the Electron `userData` directory
(on Windows: `%APPDATA%\Veil Browser\`):

- **Per profile** (each profile is isolated in its own Chromium session
  partition, `persist:veil-<profileId>`): cookies, cache, localStorage,
  IndexedDB, and other site storage, in separate on-disk directories.
- **App data file** (`veil-data.json`): profile names/icons/colors, privacy
  and proxy settings, history, bookmarks, download records, theme choice,
  and your license token if you activated Premium.
- **Proxy passwords** are encrypted with Electron `safeStorage`, which on
  Windows uses DPAPI tied to your Windows user account. They are never sent
  anywhere except to your configured proxy during authentication, and are
  never exposed back to the browser UI after saving.
- **Downloads** are saved to your Downloads folder or a per-profile folder
  you choose.

Nothing in this list leaves your machine unless you copy it yourself.

## Search

When you type a search query (rather than a URL) in the address bar, Veil
sends it to **DuckDuckGo** (`duckduckgo.com`). DuckDuckGo's own privacy
policy applies to that query. Veil adds no tracking parameters of its own.
If you prefer, navigate directly to a search engine of your choice instead.

## Secure DNS

If you enable Secure DNS, hostname lookups are sent over HTTPS
(DNS-over-HTTPS) to the resolver you select/configure instead of your
system/network DNS resolver. That resolver can see the hostnames you look up
(but not page content). In "automatic" mode, Chromium's default DoH behavior
applies. You can turn Secure DNS off entirely in the Privacy Center.

## Proxies

If you configure a proxy for a profile, that profile's traffic goes through
the proxy you chose, and the proxy operator can see connection metadata (and,
for plain HTTP sites, content). Veil does not operate any proxy service.
With proxy-only (fail-closed) mode enabled, Veil blocks navigation rather
than connecting directly if the proxy is unreachable.

## Premium licenses

Premium activation is **offline**: you paste a signed license token, and Veil
verifies its Ed25519 signature locally against an embedded public key. No
activation request is sent to any server by the browser. If you purchased a
license, whatever information you gave the seller at purchase time is governed
by the seller's policy, not by the browser. (The public licensing server is
not yet live as of version 0.1.0.)

## Websites you visit

Websites can still see your IP address (unless you use a proxy/VPN), set
first-party cookies, and attempt fingerprinting. Veil's privacy controls
reduce this — see [ARCHITECTURE.md](ARCHITECTURE.md) for exactly what each
control does and does not do — but no browser can make you anonymous.
Veil is not Tor and does not claim to be.

## Your control over your data

- Clear history, or clear all site data, per profile, from within Veil.
- Delete a profile to erase its cookies, cache, storage, history, bookmarks,
  and download records.
- Uninstall Veil and delete `%APPDATA%\Veil Browser\` to remove everything.

## Changes to this policy

If a future version of Veil ever adds any data collection, this policy and
the release notes will say so explicitly, before or with that release — not
after.
