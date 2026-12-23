# Veil Browser — Build Contract (all agents read this first)

Project root: ~/workspace/veil-browser . Node 24, npm deps ALREADY INSTALLED (electron 37, react 19, vite 6, typescript 5.8, vitest 3, electron-builder 26). Do NOT run npm install. Do NOT edit files outside your assignment. Do NOT edit package.json or src/shared/types.ts.

## Architecture decision (honest, final)
- Electron + Chromium (WebContentsView per tab). TypeScript + React renderer.
- Gecko: NOT integrated. Embedding Gecko in a desktop app is not practically feasible today: GeckoView is Android-only, XULRunner/embedding APIs were removed years ago, and shipping a forked Firefox is a different product. We do NOT fake a dual-engine selector. Engine indicator shows "Chromium" truthfully. Document this in limitations.
- Profile isolation: each profile gets Electron session partition `persist:veil-<profileId>` → separate cookies, cache, localStorage, IndexedDB on disk. History/bookmarks/downloads stored per-profile in app data JSON.
- Security: contextIsolation true, nodeIntegration false, sandbox true for renderer AND web contents. Preload bridge only. No TLS bypass. External URLs validated (http/https/mailto only).
- Premium: Ed25519-signed license token verified in main against embedded public key (src/core/license.ts). No editable local flag. Free = 2 profiles, Premium = 10.
- Proxy fail-closed: proxyOnly + failed test/unreachable → session proxy pointed at a dead local endpoint so nothing leaks direct, navigation blocked with error state. Never silently direct.

## IPC channels (main handles, preload exposes as window.veil per VeilApi in src/shared/types.ts)
veil:getState, veil:navigate, veil:newTab, veil:closeTab, veil:selectTab, veil:back, veil:forward,
veil:reload, veil:stop, veil:createProfile, veil:updateProfile, veil:deleteProfile, veil:selectProfile,
veil:setPrivacy, veil:setProxy, veil:testProxy, veil:addBookmark, veil:removeBookmark, veil:clearHistory,
veil:clearSiteData, veil:downloadAction, veil:setTheme, veil:activateLicense, veil:openExternal,
veil:setChromeHeight, veil:newWindow. Main pushes full AppState on 'veil:state' after any change.

## Module map (owner = agent)
- src/core/url.ts — normalizeInput(input): string (URL or search), isSafeExternalUrl, registrableDomain approx, isThirdParty(requestUrl, pageUrl)
- src/core/proxy.ts — buildProxyRules(cfg): string, validateProxy(cfg): string|null, isProxyConfigUsable
- src/core/license.ts — verifyLicense(token, publicKeyPem, now?): Entitlement-like result; parseLicensePayload; FREE_MAX=2 PREMIUM_MAX=10; canCreateProfile(count, entitlement)
- src/core/privacy.ts — TRACKER_DOMAINS: string[], isTrackerUrl(url): boolean, fingerprintGuardScript(cfg): string (JS injected into page main world), doNotTrackHeader
- src/core/store.ts — pure helpers: createProfileRecord(name,icon,color,id,now), sanitizeProfilePatch, pruneHistory(entries, max)
- src/main/profileStore.ts — class ProfileStore: load/save JSON in userData (veil-data.json), profiles/history/bookmarks/downloads/theme/licenseToken, encrypt/decrypt proxy passwords via safeStorage, deleteProfileData(partition clearing handled by caller)
- src/main/sessionManager.ts — applyPrivacyToSession(session, profile, onBlocked), applyProxyToSession(session, profile): Promise<{ok,message}>, testProxyConnection(cfg): Promise<{ok,message}> (real TCP/HTTP CONNECT or SOCKS5 handshake via net), permission handler setup
- src/main/downloadManager.ts — class DownloadManager: attach(session, profile), actions pause/resume/cancel/open/showInFolder, emits state changes via callback
- src/main/main.ts — app lifecycle, windows, WebContentsView tab management, all IPC handlers, history recording, license activation, keyboard shortcuts, multi-window. Imports the three managers + core modules. Renderer loaded from dist/renderer/index.html (file) or VITE_DEV_SERVER_URL env.
- src/main/preload.ts — contextBridge exposing window.veil exactly per VeilApi. Also src/main/pagePreload.ts — sandboxed preload for web contents that injects fingerprint guard based on query args? Simpler: main uses webContents.executeJavaScript on dom-ready with fingerprintGuardScript. pagePreload may be omitted if main does that; preload agent decides and notes it.
- src/renderer/App.tsx — full UI shell: tab bar, toolbar, address bar, panels routing. Imports components from ./components and styles.css.
- src/renderer/components.tsx — panel components: ProfilesPanel, PrivacyPanel, ProxyPanel, DownloadsPanel, HistoryPanel, BookmarksPanel, SettingsPanel, DiagnosticsPanel, PremiumPanel, AboutPanel. Props: {state: AppState} and use window.veil directly.
- src/renderer/styles.css — premium dark/light design system, CSS vars, [data-theme=light] overrides.
- src/renderer/main.tsx + index.html (project root index.html for vite) + vite.config.ts + tsconfig*.json — build config agent. Vite root = project root, build.outDir = dist/renderer, base './'. Main tsconfig: module commonjs, outDir dist, rootDir src, includes src/main, src/core, src/shared. Renderer tsconfig: jsx react-jsx, moduleResolution bundler, noEmit.
- tests/*.test.ts — each core agent writes tests for own module. Integration agent writes tests/integration.test.ts (profile limit + proxy fail-closed logic + license + isolation partition naming) and scripts/smoke.mjs (launches built electron headless with xvfb, checks window loads, exits) — smoke only if feasible, else document.
- Docs agents: README.md, docs/INSTALL.md, docs/PRIVACY_POLICY.md, docs/KNOWN_LIMITATIONS.md, docs/SECURITY_AUDIT.md, docs/TEST_REPORT.md (placeholder updated after real run), .github/workflows/build-windows.yml (windows-latest: npm ci, test, dist:win, upload artifacts).

## Rules
- Real functionality only. No mock buttons: if a control exists it must call window.veil and main must implement it.
- Report honestly what you verified (typecheck your files if possible: npx tsc --noEmit with appropriate config may fail until all files exist — note that instead of faking).
- Keep code compact but complete. No placeholder TODOs in shipped paths.
