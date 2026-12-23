# Installing Veil Browser

Veil targets **Windows 10 and Windows 11, 64-bit**. Linux (AppImage) and
macOS (DMG) packages can be built from the same source but are not the
primary, tested target for version 0.1.0.

## Option 1: Windows installer (recommended)

1. Download `Veil-Browser-Setup-<version>-x64.exe` from the release page or
   from the GitHub Actions build artifacts.
2. Run the installer. It is a per-user install (no administrator rights
   required) and lets you choose the installation directory.
3. Launch **Veil Browser** from the Start menu or desktop shortcut.

### About the SmartScreen warning — please read

Current Veil builds are **not code-signed** with a commercial certificate.
When you run the installer, Windows SmartScreen will most likely show
"Windows protected your PC" with an unrecognized publisher. This is expected
for unsigned software; it does not by itself mean the file is malicious, but
it does mean Windows cannot verify who published it.

- Only install Veil from a source you trust (the official repository /
  release artifacts).
- If you obtained a checksum (SHA-256) with the download, verify it before
  running: `Get-FileHash .\Veil-Browser-Setup-<version>-x64.exe -Algorithm SHA256`
  in PowerShell.
- To proceed past SmartScreen, click **More info → Run anyway**. Do this only
  if you trust the source.
- If you do not want to run an unsigned installer, build Veil from source
  instead (Option 3) — you then run exactly the code you inspected.

Code signing is on the roadmap; until then this warning is a real, known
limitation, documented in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## Option 2: Portable build (no install)

Download `Veil-Browser-Portable-<version>-x64.exe` and run it directly. No
installation step; settings and profiles are still stored in your user
profile's app-data folder (see below), so "portable" means no installer, not
zero footprint on the machine. The same SmartScreen note applies.

## Option 3: Build from source

Requirements: Node.js 24 (or current LTS) and npm, on Windows, Linux, or macOS.

```bash
git clone <repository-url> veil-browser
cd veil-browser
npm install
npm test          # verify the test suite passes on your machine
npm start         # build and launch
```

To produce your own Windows installer and portable build:

```bash
npm run dist:win
```

Artifacts are written to `release/`. Building on Windows itself (or via the
included GitHub Actions workflow on `windows-latest`) is the supported path.

## Where your data lives

Veil stores everything locally, per Windows user account:

- App data (profiles, history, bookmarks, downloads list, settings,
  license token, encrypted proxy credentials):
  `%APPDATA%\Veil Browser\` (Electron `userData` directory), including a
  `veil-data.json` file and one Chromium storage directory per profile
  partition.
- Downloads: your Windows Downloads folder by default, or a per-profile
  folder if you set one.

Deleting a profile in Veil clears that profile's site data (cookies, cache,
storage) and removes its history/bookmarks/downloads records. Uninstalling
Veil does not necessarily delete `%APPDATA%\Veil Browser\`; remove that folder
manually if you want a complete wipe.

## Updating

Version 0.1.0 has **no automatic update mechanism**. To update, download or
build the newer version and install it over the existing one; your profiles
and settings in `%APPDATA%` are preserved. Check the release notes for
security fixes — as a Chromium-based browser, staying current matters (see
[SECURITY_AUDIT.md](SECURITY_AUDIT.md)).

## System requirements

- Windows 10/11, 64-bit
- ~4 GB RAM minimum recommended (Chromium-based browsers are memory-hungry;
  each open tab is its own process)
- ~300 MB free disk space for the application, plus profile data
