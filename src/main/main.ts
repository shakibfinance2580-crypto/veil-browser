// Veil Browser — Electron main process.
//
// Architecture (see docs/CONTRACT.md): Chromium via WebContentsView per tab,
// one Electron session partition per profile (`persist:veil-<profileId>`),
// which is what gives real isolation of cookies/cache/storage between
// profiles. Gecko is intentionally NOT integrated (not feasibly embeddable
// on desktop today) and there is no fake engine selector: engine is Chromium.
//
// Security posture: renderer and every web contents run with
// contextIsolation:true, nodeIntegration:false, sandbox:true. The renderer
// only reaches main through the preload bridge (window.veil). Certificate
// errors are never bypassed. External URLs are validated before
// shell.openExternal. Proxy passwords are encrypted by ProfileStore via
// safeStorage and never sent back to the renderer.

import {
  app,
  BrowserWindow,
  Menu,
  WebContentsView,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
} from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { randomFingerprint } from '../core/fingerprint';
import { canCreateProfile, EMBEDDED_PUBLIC_KEY_PEM, verifyLicense } from '../core/license';
import { fingerprintGuardScript } from '../core/privacy';
import { validateProxy } from '../core/proxy';
import {
  createProfileRecord,
  partitionForProfile,
  pruneHistory,
  sanitizeProfilePatch,
} from '../core/store';
import { isSafeExternalUrl, normalizeInput } from '../core/url';
import type {
  ApiServerStatus,
  AppState,
  Entitlement,
  PrivacyConfig,
  Profile,
  ProxyConfig,
  TabState,
} from '../shared/types';
import { VeilApiServer } from './apiServer';
import { DownloadManager } from './downloadManager';
import { ProfileStore, type StoredProfile } from './profileStore';
import {
  applyPrivacyToSession,
  applyProxyToSession,
  effectiveUserAgent,
  forgetProfileSession,
  injectFingerprint,
  testProxyConnection,
} from './sessionManager';

// ---------------------------------------------------------------------------
// Pre-ready Chromium switches (WebRTC policy + Secure DNS)
//
// These switches only take effect if set before app ready, and Chromium
// applies them process-wide, so they are derived from the stored profiles at
// startup:
//  - WebRTC: if ANY profile enables webrtcProtection we force
//    `disable_non_proxied_udp`, so WebRTC cannot leak the real IP around a
//    proxy. There is no supported per-session WebRTC policy API in Electron;
//    toggling this setting therefore takes full effect on next launch (the
//    Privacy Center copy must say so). We deliberately do not stub out
//    RTCPeerConnection in pages — that breaks calls and is fingerprintable.
//  - Secure DNS (DoH): taken from the active profile at startup. Changing it
//    in Settings requires a restart to take effect (documented limitation).
// We read veil-data.json directly here instead of ProfileStore because
// safeStorage is not guaranteed usable before `ready`.
// ---------------------------------------------------------------------------

interface StartupPrivacy {
  anyWebrtcProtection: boolean;
  secureDns: PrivacyConfig['secureDns'];
  secureDnsServer?: string;
}

function readStartupPrivacy(userDataDir: string): StartupPrivacy {
  const fallback: StartupPrivacy = { anyWebrtcProtection: true, secureDns: 'automatic' };
  try {
    const raw = JSON.parse(
      fs.readFileSync(path.join(userDataDir, 'veil-data.json'), 'utf8'),
    ) as {
      activeProfileId?: string;
      profiles?: Array<{ id?: string; privacy?: Partial<PrivacyConfig> }>;
    };
    const profiles = Array.isArray(raw.profiles) ? raw.profiles : [];
    const active =
      profiles.find((p) => p.id === raw.activeProfileId) ?? profiles[0];
    return {
      anyWebrtcProtection: profiles.some((p) => p.privacy?.webrtcProtection !== false),
      secureDns: active?.privacy?.secureDns ?? 'automatic',
      secureDnsServer: active?.privacy?.secureDnsServer,
    };
  } catch {
    return fallback;
  }
}

app.setName('Veil Browser');

// ---------------------------------------------------------------------------
// Self-healing: local error log + crash recovery
//
// Unexpected errors are recorded locally (userData/veil-errors.log, capped
// at ~1 MB) and the app keeps running where it safely can. Recovery NEVER
// deletes user profiles, cookies, or configuration. Log lines are sanitized:
// URLs lose their query string/fragment and credential-looking values are
// redacted, so secrets never land in the log.
// ---------------------------------------------------------------------------

const MAX_ERROR_LOG_BYTES = 1024 * 1024;

function sanitizeForLog(text: string): string {
  return text
    .replace(/https?:\/\/[^\s'")\]]+/gi, (m) => {
      try {
        const u = new URL(m);
        return `${u.origin}${u.pathname}`;
      } catch {
        return '[url]';
      }
    })
    .replace(/\b(password|passwd|token|license|authorization|cookie)\b\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .slice(0, 4000);
}

function logError(context: string, err: unknown): void {
  try {
    const message =
      err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    const line = `[${new Date().toISOString()}] ${context}: ${sanitizeForLog(message)}\n`;
    console.error(line.trim());
    const logPath = path.join(app.getPath('userData'), 'veil-errors.log');
    try {
      const size = fs.statSync(logPath).size;
      if (size > MAX_ERROR_LOG_BYTES) {
        // Rotate by keeping only the newest quarter; never grow unbounded.
        const tail = fs.readFileSync(logPath).subarray(-MAX_ERROR_LOG_BYTES / 4);
        fs.writeFileSync(logPath, tail);
      }
    } catch {
      /* log file does not exist yet */
    }
    fs.appendFileSync(logPath, line);
  } catch {
    /* logging must never crash the app */
  }
}

process.on('uncaughtException', (err) => {
  // Non-fatal by policy: log and keep the browser (and user data) alive.
  logError('uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  logError('unhandledRejection', reason);
});

{
  const startup = readStartupPrivacy(app.getPath('userData'));
  if (startup.anyWebrtcProtection) {
    app.commandLine.appendSwitch(
      'force-webrtc-ip-handling-policy',
      'disable_non_proxied_udp',
    );
  }
  if (startup.secureDns === 'off') {
    app.commandLine.appendSwitch('dns-over-https-mode', 'off');
  } else if (startup.secureDns === 'secure') {
    app.commandLine.appendSwitch('dns-over-https-mode', 'secure');
    if (startup.secureDnsServer) {
      app.commandLine.appendSwitch('dns-over-https-templates', startup.secureDnsServer);
    }
  } else {
    app.commandLine.appendSwitch('dns-over-https-mode', 'automatic');
  }
  // Never allow insecure content / certificate bypasses to be switched on.
  app.commandLine.removeSwitch('ignore-certificate-errors');
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface TabRecord {
  id: string;
  windowId: number;
  profileId: string;
  view: WebContentsView;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  /** True while main itself is loading an internal data: error page. */
  internalLoad: boolean;
}

interface WindowRecord {
  win: BrowserWindow;
  activeTabId: string | null;
  chromeHeight: number;
  /** Renderer crash auto-reloads since last successful load (max 1). */
  rendererReloads: number;
}

const DEFAULT_CHROME_HEIGHT = 96;
const HOME_URL = 'about:blank';

let store: ProfileStore;
let downloadManager: DownloadManager;
let apiServer: VeilApiServer | null = null;
let defaultUserAgent = '';
let updateAvailable: { version: string; url: string } | null = null;

const windows = new Map<number, WindowRecord>();
const tabs = new Map<string, TabRecord>();
const proxyStatus = new Map<
  string,
  { ok: boolean | null; message: string; checkedAt?: number }
>();
const blockedTrackers = new Map<string, number>();
/** Profiles whose session proxy has been applied at least once this run. */
const proxyApplied = new Set<string>();

let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
let downloadSaveTimer: ReturnType<typeof setTimeout> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** store.save() that can never throw into a caller (disk-full safe). */
function saveStore(): void {
  try {
    store.save();
  } catch (err) {
    logError('store.save', err);
  }
}

/**
 * Debounced persistence for high-frequency writes (history, titles, active
 * profile). Structural changes (profiles, proxy, license) still save
 * immediately via saveStore(); before-quit flushes any pending write.
 */
function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveStore();
  }, 400);
  if (typeof saveTimer === 'object' && 'unref' in saveTimer) saveTimer.unref();
}

function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveStore();
}

function getProfile(profileId: string): StoredProfile | undefined {
  return store.getProfile(profileId);
}

function activeProfile(): StoredProfile {
  return (
    store.getProfile(store.data.activeProfileId) ?? store.data.profiles[0]
  );
}

function getEntitlement(): Entitlement {
  const token = store.data.licenseToken;
  if (!token) {
    return { tier: 'free', maxProfiles: 2, valid: false, reason: 'Free plan.' };
  }
  return verifyLicense(token, EMBEDDED_PUBLIC_KEY_PEM);
}

/** Profile copy with the decrypted proxy password, for sessionManager only. */
function profileWithProxyPassword(profile: StoredProfile): Profile {
  const copy = JSON.parse(JSON.stringify(profile)) as StoredProfile;
  delete copy.proxy.passwordEnc;
  const password = store.getProxyPassword(profile.id);
  if (password !== undefined) copy.proxy.password = password;
  else delete copy.proxy.password;
  return copy;
}

function downloadDirFor(profile: Profile): string {
  if (profile.downloadDir) return profile.downloadDir;
  const safeName = profile.name.replace(/[<>:\"/\\\\|?*\u0000-\u001f]/g, '_').trim() || 'Profile';
  const dir = path.join(app.getPath('downloads'), 'Veil', safeName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname.startsWith('192.168.') ||
    hostname.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

/** Upgrade http->https when the profile requires it (localhost exempt). */
function applyHttpsOnly(profile: StoredProfile, url: string): string {
  if (!profile.privacy.httpsOnly) return url;
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' && !isLocalHost(u.hostname)) {
      u.protocol = 'https:';
      return u.toString();
    }
  } catch {
    /* not a URL; leave as-is */
  }
  return url;
}

function isAllowedNavigation(url: string): boolean {
  if (url === HOME_URL) return true;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Fail-closed check: proxy-only profile whose proxy is known-unreachable
 * must not navigate at all. (applyProxyToSession also points the session at
 * a dead endpoint, so even a navigation that slips past this check cannot
 * leak direct.)
 */
function proxyBlocksNavigation(profile: StoredProfile): boolean {
  if (profile.proxy.type === 'none' || !profile.proxy.proxyOnly) return false;
  return proxyStatus.get(profile.id)?.ok === false;
}

/** Plain-language explanation for a Chromium net error code. */
function explainNetError(
  errorCode: number,
  errorDescription: string,
  profile: StoredProfile | undefined,
): { title: string; explanation: string; hint: string } {
  const proxyHint =
    profile && profile.proxy.type !== 'none'
      ? 'This profile uses a proxy — check it in Proxy Manager. In proxy-only mode Veil never falls back to a direct connection.'
      : 'Check your internet connection, then try again.';
  switch (errorCode) {
    case -105: // ERR_NAME_NOT_RESOLVED
      return {
        title: "This site can't be reached",
        explanation: 'Veil could not find the address of this site. The domain may not exist, or DNS lookup failed.',
        hint: 'Check the spelling of the address. ' + proxyHint,
      };
    case -106: // ERR_INTERNET_DISCONNECTED
      return {
        title: 'No internet connection',
        explanation: 'Your device appears to be offline, so the page could not load.',
        hint: 'Reconnect to Wi-Fi or your network, then try again.',
      };
    case -102: // ERR_CONNECTION_REFUSED
      return {
        title: 'Connection refused',
        explanation: 'The site actively refused the connection. The server may be down or blocking requests.',
        hint: proxyHint,
      };
    case -101: // ERR_CONNECTION_RESET
    case -100: // ERR_CONNECTION_CLOSED
      return {
        title: 'Connection interrupted',
        explanation: 'The connection was reset before the page finished loading.',
        hint: proxyHint,
      };
    case -118: // ERR_CONNECTION_TIMED_OUT
    case -7: // ERR_TIMED_OUT
      return {
        title: 'The site took too long to respond',
        explanation: 'Veil waited, but the server did not answer in time.',
        hint: proxyHint,
      };
    case -130: // ERR_PROXY_CONNECTION_FAILED
    case -136: // ERR_PROXY_AUTH_UNSUPPORTED / proxy errors family
    case -111: // ERR_TUNNEL_CONNECTION_FAILED
      return {
        title: 'Proxy connection failed',
        explanation: 'Veil could not connect through the proxy configured for this profile, so the page was not loaded.',
        hint: 'Check the proxy host, port and credentials in Proxy Manager, then use Test connection. Veil will not silently connect directly in proxy-only mode.',
      };
    case -200: // CERT_COMMON_NAME_INVALID
    case -201: // CERT_DATE_INVALID
    case -202: // CERT_AUTHORITY_INVALID
    case -203: // CERT_CONTAINS_ERRORS
    case -207: // CERT_INVALID
    case -501: // ERR_INSECURE_RESPONSE
      return {
        title: 'This connection is not private',
        explanation: "The site's security certificate could not be verified. Someone may be intercepting the connection, or the site is misconfigured. Veil blocked the page to protect you.",
        hint: 'Do not enter passwords or payment details on this site. If you trust this network, check your device date/time and try again later.',
      };
    case -107: // ERR_SSL_PROTOCOL_ERROR
      return {
        title: 'Secure connection failed',
        explanation: 'Veil could not establish an encrypted connection to this site.',
        hint: proxyHint,
      };
    case -109: // ERR_ADDRESS_UNREACHABLE
      return {
        title: 'Address unreachable',
        explanation: 'The network could not reach this address.',
        hint: proxyHint,
      };
    case -21: // ERR_NETWORK_CHANGED
      return {
        title: 'Network changed',
        explanation: 'Your network connection changed while the page was loading.',
        hint: 'Try again — it usually works on the second attempt.',
      };
    default:
      return {
        title: 'This page could not be loaded',
        explanation: `Something went wrong while loading the page (${errorDescription || 'unknown error'}).`,
        hint: proxyHint,
      };
  }
}

/**
 * Internal error page as a data: URL. Fully self-contained (inline CSS, no
 * external resources), dark premium styling matching the Veil UI, XSS-safe:
 * every interpolated value is HTML-escaped, and the retry target is embedded
 * as a JSON string with '<' escaped so it cannot break out of the script.
 */
function errorPageUrl(
  title: string,
  message: string,
  url: string,
  opts?: { hint?: string; code?: number },
): string {
  const retryable = /^https?:\/\//i.test(url);
  const retryTarget = retryable ? url : HOME_URL;
  const retryJs = JSON.stringify(retryTarget).replace(/</g, '\\u003c');
  const codeChip =
    opts?.code !== undefined
      ? `<span class="chip">Error ${escapeHtml(String(opts.code))}</span>`
      : '';
  const hint = opts?.hint ? `<p class="hint">${escapeHtml(opts.hint)}</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} — Veil</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#e8ebf4;padding:24px;
background:radial-gradient(720px 420px at 20% -10%,rgba(109,93,246,.28),transparent 60%),
radial-gradient(720px 420px at 85% 110%,rgba(20,184,166,.20),transparent 60%),#0b0e14}
main{max-width:560px;width:100%;text-align:center;background:rgba(255,255,255,.045);
border:1px solid rgba(255,255,255,.09);border-radius:20px;padding:40px 36px;
box-shadow:0 24px 60px rgba(0,0,0,.45)}
.logo{width:64px;height:64px;margin:0 auto 18px;border-radius:18px;display:grid;place-items:center;
font-size:34px;font-weight:800;color:#fff;background:linear-gradient(145deg,#6d5df6,#14b8a6);
box-shadow:0 14px 36px rgba(109,93,246,.45)}
h1{font-size:24px;margin:0 0 10px;letter-spacing:-.01em}
p{color:#9aa5bb;line-height:1.6;margin:0 0 12px;font-size:15px}
.hint{font-size:13.5px;color:#7d8aa5}
.url{display:inline-block;max-width:100%;word-break:break-all;background:rgba(255,255,255,.06);
border:1px solid rgba(255,255,255,.09);border-radius:999px;padding:6px 14px;
font-size:13px;color:#c4cbdd;margin:6px 0 4px}
.chip{display:inline-block;margin-left:8px;padding:6px 12px;border-radius:999px;font-size:12px;
background:rgba(244,114,182,.12);border:1px solid rgba(244,114,182,.35);color:#f9a8d4}
.actions{display:flex;gap:12px;justify-content:center;margin-top:26px;flex-wrap:wrap}
button{font:inherit;font-size:15px;font-weight:600;border-radius:999px;padding:12px 28px;cursor:pointer;
transition:transform .15s ease,box-shadow .15s ease,background .15s ease}
button:hover{transform:translateY(-1px)}button:active{transform:scale(.97)}
.primary{border:none;color:#fff;background:linear-gradient(90deg,#6d5df6,#14b8a6);
box-shadow:0 10px 28px rgba(109,93,246,.40)}
.ghost{background:transparent;color:#c4cbdd;border:1px solid rgba(255,255,255,.16)}
.ghost:hover{border-color:#7c6cff;color:#fff}
</style></head><body><main>
<div class="logo" aria-hidden="true">V</div>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
${hint}
<div><span class="url">${escapeHtml(url)}</span>${codeChip}</div>
<div class="actions">
<button class="primary" onclick="location.href=${retryJs}">Try again</button>
<button class="ghost" onclick="location.href='about:blank'">Go to new tab</button>
</div>
</main></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function loadErrorPage(
  tab: TabRecord,
  title: string,
  message: string,
  url: string,
  opts?: { hint?: string; code?: number },
): void {
  tab.internalLoad = true;
  tab.title = title;
  tab.url = url;
  tab.loading = false;
  void tab.view.webContents
    .loadURL(errorPageUrl(title, message, url, opts))
    .catch((err) => {
      // View destroyed or renderer gone: log, never throw into callers.
      logError('loadErrorPage', err);
    });
  broadcastState();
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function ensureSession(profile: StoredProfile): Session {
  const sess = session.fromPartition(partitionForProfile(profile.id));
  applyPrivacyToSession(sess, profile, () => {
    blockedTrackers.set(profile.id, (blockedTrackers.get(profile.id) ?? 0) + 1);
    broadcastState();
  });
  sess.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));
  downloadManager.attach(sess, profile, downloadDirFor);
  if (!proxyApplied.has(profile.id)) {
    proxyApplied.add(profile.id);
    void applyProxy(profile).catch(() => {
      /* status is recorded inside applyProxy */
    });
  }
  return sess;
}

async function applyProxy(
  profile: StoredProfile,
): Promise<{ ok: boolean; message: string }> {
  const sess = session.fromPartition(partitionForProfile(profile.id));
  let result: { ok: boolean; message: string };
  try {
    const withPassword = profileWithProxyPassword(profile);
    result = await applyProxyToSession(sess, withPassword, withPassword.proxy.password);
  } catch (err) {
    result = {
      ok: false,
      message: err instanceof Error ? err.message : 'Proxy configuration failed.',
    };
    if (profile.proxy.proxyOnly && profile.proxy.type !== 'none') {
      // Fail closed even if sessionManager threw: point at a dead endpoint.
      try {
        await sess.setProxy({ proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9' });
      } catch {
        /* nothing more we can do; navigation guard also blocks */
      }
    }
  }
  proxyStatus.set(profile.id, { ...result, checkedAt: Date.now() });
  broadcastState();
  return result;
}

// ---------------------------------------------------------------------------
// AppState / broadcast
// ---------------------------------------------------------------------------

function tabState(tab: TabRecord, activeTabId: string | null): TabState {
  const wc = tab.view.webContents;
  const history = wc.isDestroyed() ? null : wc.navigationHistory;
  return {
    id: tab.id,
    profileId: tab.profileId,
    title: tab.title || 'New Tab',
    url: tab.url === HOME_URL ? '' : tab.url,
    favicon: tab.favicon,
    loading: tab.loading,
    canGoBack: history ? history.canGoBack() : false,
    canGoForward: history ? history.canGoForward() : false,
    active: tab.id === activeTabId,
  };
}

function buildState(windowId?: number): AppState {
  const winRec = windowId !== undefined ? windows.get(windowId) : undefined;
  const windowTabs = [...tabs.values()].filter(
    (t) => windowId === undefined || t.windowId === windowId,
  );
  const profileIds = new Set(store.data.profiles.map((p) => p.id));
  return {
    profiles: store.publicProfiles(),
    activeProfileId: store.data.activeProfileId,
    tabs: windowTabs.map((t) => tabState(t, winRec?.activeTabId ?? null)),
    activeTabId: winRec?.activeTabId ?? null,
    history: [...store.data.history]
      .sort((a, b) => b.visitedAt - a.visitedAt)
      .slice(0, 500),
    bookmarks: [...store.data.bookmarks].sort((a, b) => b.createdAt - a.createdAt),
    downloads: downloadManager.list().filter((d) => profileIds.has(d.profileId)),
    entitlement: getEntitlement(),
    theme: store.data.theme,
    engine: 'chromium',
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
      node: process.versions.node,
    },
    proxyStatus: Object.fromEntries(proxyStatus),
    blockedTrackers: Object.fromEntries(blockedTrackers),
    apiServer: apiServerStatus(),
    updateAvailable,
  };
}

/** Push fresh state to every window (each sees its own tabs), debounced. */
function broadcastState(): void {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    for (const [windowId, rec] of windows) {
      if (rec.win.isDestroyed() || rec.win.webContents.isDestroyed()) continue;
      try {
        rec.win.webContents.send('veil:state', buildState(windowId));
      } catch (err) {
        logError('broadcastState', err);
      }
    }
  }, 50);
  if (typeof broadcastTimer === 'object' && 'unref' in broadcastTimer) {
    broadcastTimer.unref();
  }
}

// ---------------------------------------------------------------------------
// Update check (GitHub Releases)
//
// Published releases reach every installed copy: 5s after startup we ask
// GitHub for the latest release and, if its tag is a newer semver than the
// running app, surface a dismissible banner in the renderer linking to the
// release page. Every failure (offline, rate-limited, malformed payload) is
// silent — no banner, no error UI, nothing logged with user data.
// ---------------------------------------------------------------------------

/** Compare two semver-ish strings ("v1.2.3", "1.2", "1.2.3-beta.1").
 *  Returns >0 if a is newer, <0 if b is newer, 0 if equal. A release
 *  outranks a prerelease of the same core version; prerelease identifiers
 *  compare dot-by-dot (numeric < alphanumeric, numeric numerically). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { core: number[]; pre: string[] } => {
    const clean = v.trim().replace(/^v/i, '').split('+')[0];
    const [corePart, ...preParts] = clean.split('-');
    const core = corePart.split('.').map((n) => {
      const num = Number.parseInt(n, 10);
      return Number.isFinite(num) && num > 0 ? num : 0;
    });
    while (core.length < 3) core.push(0);
    return { core, pre: preParts.join('-').split('.').filter(Boolean) };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i];
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1; // release > prerelease
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1; // shorter prerelease list is older
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x) ? Number(x) : null;
    const yn = /^\d+$/.test(y) ? Number(y) : null;
    if (xn !== null && yn !== null) {
      if (xn !== yn) return xn - yn;
    } else if (xn !== null) return -1; // numeric < alphanumeric
    else if (yn !== null) return 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

async function checkForUpdate(): Promise<void> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(
        'https://api.github.com/repos/shakibfinance2580-crypto/veil-browser/releases/latest',
        {
          signal: controller.signal,
          headers: {
            'User-Agent': `VeilBrowser/${app.getVersion()}`,
            Accept: 'application/vnd.github+json',
          },
        },
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return;
    const data = (await res.json()) as { tag_name?: unknown; html_url?: unknown };
    if (typeof data.tag_name !== 'string' || typeof data.html_url !== 'string') return;
    const version = data.tag_name.trim().replace(/^v/i, '');
    // Only ever link to our own release pages on github.com.
    if (!/^https:\/\/github\.com\/shakibfinance2580-crypto\/veil-browser\//.test(data.html_url)) return;
    if (compareVersions(version, app.getVersion()) > 0) {
      updateAvailable = { version, url: data.html_url };
      broadcastState();
    }
  } catch {
    // Offline / DNS / timeout / bad JSON: silently no banner.
  }
}

// ---------------------------------------------------------------------------
// Windows & tab layout
//
// The renderer chrome (tab bar + toolbar) sits above the WebContentsView.
// The renderer reports its height via veil:setChromeHeight; when a panel
// (Profiles, Privacy, ...) is open the renderer reports the full window
// height, which shrinks the page view to zero height and effectively hides
// it behind the panel overlay. There is deliberately no separate
// setViewVisible IPC in the contract — chrome height is the mechanism.
// ---------------------------------------------------------------------------

function layoutWindow(rec: WindowRecord): void {
  if (rec.win.isDestroyed()) return;
  const { width, height } = rec.win.getContentBounds();
  const chrome = Math.max(0, Math.min(rec.chromeHeight, height));
  for (const tab of tabs.values()) {
    if (tab.windowId !== rec.win.id) continue;
    const isActive = tab.id === rec.activeTabId;
    tab.view.setVisible(isActive);
    tab.view.setBounds({
      x: 0,
      y: chrome,
      width,
      height: Math.max(0, height - chrome),
    });
  }
}

function createWindow(profileId?: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#0f1117',
    title: 'Veil Browser',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const rec: WindowRecord = {
    win,
    activeTabId: null,
    chromeHeight: DEFAULT_CHROME_HEIGHT,
    rendererReloads: 0,
  };
  windows.set(win.id, rec);

  // Renderer navigation is locked to our own UI (dev server or local file).
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const allowed =
      url.startsWith('file://') || (devUrl !== undefined && url.startsWith(devUrl));
    if (!allowed) event.preventDefault();
  });
  win.webContents.on('before-input-event', (event, input) =>
    handleShortcut(event, input, rec),
  );
  win.webContents.on('did-finish-load', () => {
    rec.rendererReloads = 0;
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    logError(
      'renderer.renderProcessGone',
      new Error(`reason=${details.reason} exitCode=${details.exitCode}`),
    );
    // Self-heal the UI once; repeated crashes stop here to avoid a reload
    // loop. Tabs/profiles live in main + partitions and survive this.
    if (details.reason !== 'clean-exit' && rec.rendererReloads < 1 && !win.isDestroyed()) {
      rec.rendererReloads += 1;
      win.webContents.reload();
    }
  });
  win.webContents.on('unresponsive', () => {
    logError('renderer.unresponsive', new Error('UI renderer unresponsive'));
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }

  if (process.env.VEIL_SMOKE) {
    // CI/QA smoke mode: verify renderer loads, dump screenshot(s), quit.
    // VEIL_SMOKE_PANELS=1 additionally screenshots the new-tab page and
    // every panel (clicking each .panel-nav-btn) into VEIL_SMOKE_DIR.
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const capture = async (file: string) => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(file, img.toPNG());
    };
    win.webContents.once('did-finish-load', () => {
      void (async () => {
        try {
          await sleep(1500);
          const title = await win.webContents.executeJavaScript('document.title');
          const hasBridge = await win.webContents.executeJavaScript('typeof window.veil');
          if (process.env.VEIL_SMOKE_PANELS) {
            const dir = process.env.VEIL_SMOKE_DIR || '/tmp/veil-panels';
            fs.mkdirSync(dir, { recursive: true });
            // Dismiss onboarding if present: set the flag and click Skip.
            const dismissed = await win.webContents.executeJavaScript(`(() => {
              try { localStorage.setItem('veil-onboarded', '1'); } catch {}
              const btns = [...document.querySelectorAll('button')];
              const skip = btns.find((b) => /^(skip|get started|done|close)$/i.test((b.textContent || '').trim()));
              if (skip) { skip.click(); return true; }
              return false;
            })()`);
            if (dismissed) await sleep(600);
            await capture(path.join(dir, 'newtab.png'));
            const labels: string[] = await win.webContents.executeJavaScript(
              `[...document.querySelectorAll('.panel-nav-btn')].map((b) => (b.textContent || '').trim())`,
            );
            for (let i = 0; i < labels.length; i++) {
              await win.webContents.executeJavaScript(
                `document.querySelectorAll('.panel-nav-btn')[${i}]?.click()`,
              );
              await sleep(700);
              const slug =
                labels[i].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
                `panel-${i}`;
              await capture(path.join(dir, `panel-${slug}.png`));
              console.log(`VEIL_SMOKE_PANEL ${slug}`);
            }
            console.log(
              `VEIL_SMOKE_OK title=${title} bridge=${hasBridge} panels=${labels.length} dir=${dir}`,
            );
          } else {
            await capture(process.env.VEIL_SMOKE_SHOT || '/tmp/veil-smoke.png');
            console.log(`VEIL_SMOKE_OK title=${title} bridge=${hasBridge}`);
          }
        } catch (err) {
          console.error('VEIL_SMOKE_FAIL', err);
          logError('smoke', err);
          process.exitCode = 1;
        } finally {
          app.quit();
        }
      })();
    });
  }

  win.on('resize', () => layoutWindow(rec));
  win.on('closed', () => {
    for (const tab of [...tabs.values()]) {
      if (tab.windowId === win.id) destroyTab(tab, false);
    }
    windows.delete(win.id);
  });

  const profile = (profileId && getProfile(profileId)) || activeProfile();
  createTab(rec, profile.id, HOME_URL);
  return win;
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function createTab(
  rec: WindowRecord,
  profileId: string,
  url: string,
  activate = true,
): TabRecord {
  const profile = getProfile(profileId) ?? activeProfile();
  ensureSession(profile);

  const view = new WebContentsView({
    webPreferences: {
      partition: partitionForProfile(profile.id),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: profile.privacy.javascriptEnabled,
      // No preload in web pages: the fingerprint guard is injected from
      // main on dom-ready, so pages get zero extra privileged surface.
    },
  });

  const tab: TabRecord = {
    id: randomUUID(),
    windowId: rec.win.id,
    profileId: profile.id,
    view,
    title: 'New Tab',
    url: HOME_URL,
    loading: false,
    internalLoad: false,
  };
  tabs.set(tab.id, tab);
  rec.win.contentView.addChildView(view);
  view.webContents.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));

  wireTabEvents(rec, tab);
  if (activate) selectTabInternal(rec, tab.id);
  else layoutWindow(rec);

  if (url && url !== HOME_URL) navigateTab(tab, url);
  else void view.webContents.loadURL(HOME_URL).catch(() => undefined);
  broadcastState();
  return tab;
}

function destroyTab(tab: TabRecord, relayout = true): void {
  tabs.delete(tab.id);
  const rec = windows.get(tab.windowId);
  if (rec && !rec.win.isDestroyed()) {
    try {
      rec.win.contentView.removeChildView(tab.view);
    } catch {
      /* already removed */
    }
    if (rec.activeTabId === tab.id) rec.activeTabId = null;
  }
  if (!tab.view.webContents.isDestroyed()) {
    // Remove our listeners first: no event may fire into a half-closed tab,
    // and the closures capturing rec/tab are released with the contents.
    tab.view.webContents.removeAllListeners();
    tab.view.webContents.close();
  }
  if (relayout && rec) layoutWindow(rec);
}

function selectTabInternal(rec: WindowRecord, tabId: string): void {
  const tab = tabs.get(tabId);
  if (!tab) return;
  rec.activeTabId = tabId;
  if (store.data.activeProfileId !== tab.profileId) {
    store.data.activeProfileId = tab.profileId;
    scheduleSave();
  }
  layoutWindow(rec);
  broadcastState();
}

function closeTabInternal(tab: TabRecord): void {
  const rec = windows.get(tab.windowId);
  const wasActive = rec?.activeTabId === tab.id;
  const siblings = [...tabs.values()].filter(
    (t) => t.windowId === tab.windowId && t.id !== tab.id,
  );
  destroyTab(tab);
  if (rec && !rec.win.isDestroyed()) {
    if (siblings.length === 0) {
      // Never leave a window tab-less: open a fresh tab in the active profile.
      createTab(rec, store.data.activeProfileId, HOME_URL);
    } else if (wasActive) {
      selectTabInternal(rec, siblings[siblings.length - 1].id);
    }
  }
  broadcastState();
}

function navigateTab(tab: TabRecord, rawUrl: string): void {
  const profile = getProfile(tab.profileId) ?? activeProfile();
  const url = applyHttpsOnly(profile, rawUrl);
  if (!isAllowedNavigation(url)) {
    loadErrorPage(tab, 'Blocked navigation', 'Veil only opens http and https pages.', url);
    return;
  }
  if (url !== HOME_URL && proxyBlocksNavigation(profile)) {
    loadErrorPage(
      tab,
      'Proxy unreachable — navigation blocked',
      'Proxy-only browsing is on for this profile and the proxy failed its last check. ' +
        'Veil will not fall back to a direct connection. Fix the proxy in Proxy Manager, then retry.',
      url,
    );
    return;
  }
  tab.url = url;
  tab.loading = url !== HOME_URL;
  void tab.view.webContents.loadURL(url).catch(() => {
    /* did-fail-load reports the error */
  });
  broadcastState();
}

function recordHistory(tab: TabRecord, url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  const last = store.data.history[store.data.history.length - 1];
  if (last && last.profileId === tab.profileId && last.url === url) {
    last.visitedAt = Date.now();
  } else {
    store.data.history.push({
      id: randomUUID(),
      profileId: tab.profileId,
      url,
      title: tab.title && tab.title !== 'New Tab' ? tab.title : url,
      visitedAt: Date.now(),
    });
  }
  store.data.history = pruneHistory(store.data.history);
  scheduleSave();
}

function wireTabEvents(rec: WindowRecord, tab: TabRecord): void {
  const wc = tab.view.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    if (isAllowedNavigation(url) && url !== HOME_URL) {
      createTab(rec, tab.profileId, url);
    } else if (isSafeExternalUrl(url) && !/^https?:/i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  wc.on('will-navigate', (event, url) => {
    if (tab.internalLoad && url.startsWith('data:')) {
      tab.internalLoad = false;
      return;
    }
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
      if (isSafeExternalUrl(url) && !/^https?:/i.test(url)) {
        void shell.openExternal(url);
      }
      return;
    }
    const profile = getProfile(tab.profileId);
    if (profile) {
      const upgraded = applyHttpsOnly(profile, url);
      if (upgraded !== url) {
        event.preventDefault();
        navigateTab(tab, upgraded);
        return;
      }
      if (url !== HOME_URL && proxyBlocksNavigation(profile)) {
        event.preventDefault();
        loadErrorPage(
          tab,
          'Proxy unreachable — navigation blocked',
          'Proxy-only browsing is on and the proxy is unreachable. No direct connection was made.',
          url,
        );
      }
    }
  });
  // Redirects get the same scheme/proxy checks as user navigations.
  wc.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault();
  });

  wc.on('page-title-updated', (_event, title) => {
    tab.title = title || tab.title;
    const entry = [...store.data.history]
      .reverse()
      .find((h) => h.profileId === tab.profileId && h.url === tab.url);
    if (entry && title && entry.title !== title) {
      entry.title = title;
      scheduleSave();
    }
    broadcastState();
  });
  wc.on('page-favicon-updated', (_event, favicons) => {
    tab.favicon = favicons[0];
    broadcastState();
  });
  wc.on('did-start-loading', () => {
    tab.loading = true;
    broadcastState();
  });
  wc.on('did-stop-loading', () => {
    tab.loading = false;
    broadcastState();
  });
  wc.on('did-navigate', (_event, url) => {
    // Internal error page has landed; a page must not reuse this flag to
    // navigate itself to a data: URL afterwards.
    if (url.startsWith('data:')) tab.internalLoad = false;
    else tab.url = url;
    if (url === HOME_URL) tab.title = 'New Tab';
    recordHistory(tab, url);
    broadcastState();
  });
  wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame && !url.startsWith('data:')) {
      tab.url = url;
      broadcastState();
    }
  });
  wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 /* ERR_ABORTED */) return;
    if (validatedURL.startsWith('data:')) return;
    const { title, explanation, hint } = explainNetError(
      errorCode,
      errorDescription,
      getProfile(tab.profileId),
    );
    loadErrorPage(tab, title, explanation, validatedURL || tab.url, {
      hint,
      code: errorCode,
    });
  });
  wc.on('dom-ready', () => {
    const profile = getProfile(tab.profileId);
    if (!profile) return;
    // Fingerprint first (navigator/screen/timezone/canvas/webgl/audio),
    // then the existing privacy guard; each script has its own idempotence
    // guard, so re-injection in the same document is a no-op.
    injectFingerprint(wc, profile);
    const seed = [...profile.id].reduce((h, c) => ((h * 31) ^ c.charCodeAt(0)) >>> 0, 2166136261);
    const script = fingerprintGuardScript(profile.privacy, seed);
    if (script) {
      wc.executeJavaScript(script, true).catch(() => {
        /* page may have navigated away; guard reapplies on next dom-ready */
      });
    }
  });
  wc.on('before-input-event', (event, input) => handleShortcut(event, input, rec));
  wc.on('destroyed', () => {
    if (!tabs.has(tab.id)) return;
    tabs.delete(tab.id);
    logError('tab.destroyed', new Error(`Tab contents destroyed unexpectedly (${tab.url})`));
    if (!rec.win.isDestroyed()) {
      const siblings = [...tabs.values()].filter((t) => t.windowId === rec.win.id);
      if (rec.activeTabId === tab.id) rec.activeTabId = null;
      if (siblings.length === 0) {
        createTab(rec, store.data.activeProfileId, HOME_URL);
      } else if (!rec.activeTabId) {
        selectTabInternal(rec, siblings[siblings.length - 1].id);
      }
      layoutWindow(rec);
    }
    broadcastState();
  });

  // Renderer crash: show the recovery error page (Try again reloads the
  // failed URL into a fresh renderer). User data is untouched.
  wc.on('render-process-gone', (_event, details) => {
    if (!tabs.has(tab.id) || details.reason === 'clean-exit') return;
    logError(
      'tab.renderProcessGone',
      new Error(`reason=${details.reason} exitCode=${details.exitCode} url=${tab.url}`),
    );
    tab.loading = false;
    loadErrorPage(
      tab,
      'This tab crashed',
      'The page process stopped unexpectedly. Your profile, logins and other tabs are safe.',
      tab.url && tab.url !== HOME_URL ? tab.url : HOME_URL,
      { hint: 'Choose Try again to reload the page.' },
    );
  });
  wc.on('unresponsive', () => {
    logError('tab.unresponsive', new Error(`Tab unresponsive: ${tab.url}`));
    tab.loading = false;
    broadcastState();
  });
  wc.on('responsive', () => {
    logError('tab.responsive', new Error(`Tab responsive again: ${tab.url}`));
    broadcastState();
  });
}

/** Recreate a profile's tabs (e.g. after toggling JavaScript), keeping URLs. */
function recreateProfileTabs(profileId: string): void {
  const affected = [...tabs.values()].filter((t) => t.profileId === profileId);
  for (const tab of affected) {
    const rec = windows.get(tab.windowId);
    if (!rec || rec.win.isDestroyed()) continue;
    const wasActive = rec.activeTabId === tab.id;
    const url = tab.url;
    destroyTab(tab, false);
    createTab(rec, profileId, url, wasActive);
  }
  for (const rec of windows.values()) {
    if (![...tabs.values()].some((t) => t.windowId === rec.win.id)) {
      createTab(rec, store.data.activeProfileId, HOME_URL);
    }
    layoutWindow(rec);
  }
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts & menu
// ---------------------------------------------------------------------------

function focusedWindowRecord(): WindowRecord | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.has(focused.id)) return windows.get(focused.id);
  return [...windows.values()][0];
}

function activeTabOf(rec: WindowRecord): TabRecord | undefined {
  return rec.activeTabId ? tabs.get(rec.activeTabId) : undefined;
}

function handleShortcut(
  event: Electron.Event,
  input: Electron.Input,
  rec: WindowRecord,
): void {
  if (input.type !== 'keyDown') return;
  const mod = input.control || input.meta;
  const key = input.key.toLowerCase();
  const tab = activeTabOf(rec);
  let handled = true;

  if (mod && key === 't') {
    createTab(rec, store.data.activeProfileId, HOME_URL);
  } else if (mod && key === 'w') {
    if (tab) closeTabInternal(tab);
  } else if (mod && key === 'l') {
    rec.win.webContents.send('veil:focusAddress');
  } else if (mod && key === 'r') {
    tab?.view.webContents.reload();
  } else if (mod && input.shift && key === 'n') {
    createWindow(store.data.activeProfileId);
  } else if (input.alt && key === 'arrowleft') {
    if (tab?.view.webContents.navigationHistory.canGoBack()) {
      tab.view.webContents.navigationHistory.goBack();
    }
  } else if (input.alt && key === 'arrowright') {
    if (tab?.view.webContents.navigationHistory.canGoForward()) {
      tab.view.webContents.navigationHistory.goForward();
    }
  } else if (mod && key === 'tab') {
    const windowTabs = [...tabs.values()].filter((t) => t.windowId === rec.win.id);
    if (windowTabs.length > 1 && tab) {
      const idx = windowTabs.findIndex((t) => t.id === tab.id);
      const next =
        windowTabs[(idx + (input.shift ? -1 : 1) + windowTabs.length) % windowTabs.length];
      selectTabInternal(rec, next.id);
    }
  } else if (mod && /^[1-9]$/.test(key)) {
    const windowTabs = [...tabs.values()].filter((t) => t.windowId === rec.win.id);
    const target = windowTabs[Number(key) - 1];
    if (target) selectTabInternal(rec, target.id);
  } else {
    handled = false;
  }
  // preventDefault also stops the matching menu accelerator double-firing.
  if (handled) event.preventDefault();
}

function buildMenu(): void {
  const withWindow = (fn: (rec: WindowRecord) => void) => () => {
    const rec = focusedWindowRecord();
    if (rec) fn(rec);
  };
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Tab',
          accelerator: 'CmdOrCtrl+T',
          click: withWindow((rec) => createTab(rec, store.data.activeProfileId, HOME_URL)),
        },
        {
          label: 'New Window',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => createWindow(store.data.activeProfileId),
        },
        {
          label: 'Close Tab',
          accelerator: 'CmdOrCtrl+W',
          click: withWindow((rec) => {
            const tab = activeTabOf(rec);
            if (tab) closeTabInternal(tab);
          }),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'View',
      submenu: [
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          click: withWindow((rec) => activeTabOf(rec)?.view.webContents.reload()),
        },
        {
          label: 'Focus Address Bar',
          accelerator: 'CmdOrCtrl+L',
          click: withWindow((rec) => rec.win.webContents.send('veil:focusAddress')),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'History',
      submenu: [
        {
          label: 'Back',
          accelerator: 'Alt+Left',
          click: withWindow((rec) => {
            const wc = activeTabOf(rec)?.view.webContents;
            if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
          }),
        },
        {
          label: 'Forward',
          accelerator: 'Alt+Right',
          click: withWindow((rec) => {
            const wc = activeTabOf(rec)?.view.webContents;
            if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
          }),
        },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------------------
// Profile / privacy / proxy operations (shared by IPC handlers)
// ---------------------------------------------------------------------------

// --- IPC input validation: the renderer is never trusted -------------------
// Every value crossing IPC is type/range checked here. Wrong-typed fields
// fall back to the profile's current value (privacy) or reject the config
// (proxy), instead of throwing deep inside session/store code.

function isValidId(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[\u0000-\u001f]/.test(v);
}
function isBoundedString(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

const PRIVACY_BOOL_KEYS = [
  'canvasProtection', 'webglProtection', 'webrtcProtection',
  'blockThirdPartyCookies', 'trackingProtection', 'doNotTrack',
  'javascriptEnabled', 'httpsOnly',
] as const;
const PERMISSION_KEYS = [
  'media', 'geolocation', 'notifications', 'midi', 'pointerLock',
  'fullscreen', 'openExternal',
] as const;

function sanitizePrivacyInput(raw: unknown, base: PrivacyConfig): PrivacyConfig {
  const out: PrivacyConfig = { ...base, permissions: { ...base.permissions } };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  for (const key of PRIVACY_BOOL_KEYS) {
    if (typeof r[key] === 'boolean') out[key] = r[key] as boolean;
  }
  if (r.secureDns === 'off' || r.secureDns === 'automatic' || r.secureDns === 'secure') {
    out.secureDns = r.secureDns;
  }
  if (isBoundedString(r.secureDnsServer, 512)) {
    const server = r.secureDnsServer.trim();
    // DoH template must be https (may contain {dns} placeholder).
    out.secureDnsServer = server.startsWith('https://') ? server : undefined;
  } else if (r.secureDnsServer === undefined || r.secureDnsServer === '') {
    out.secureDnsServer = undefined;
  }
  if (isBoundedString(r.userAgent, 512)) {
    out.userAgent = r.userAgent.replace(/[\r\n]/g, ' ').trim();
  }
  if (r.permissions && typeof r.permissions === 'object') {
    const perms = r.permissions as Record<string, unknown>;
    for (const key of PERMISSION_KEYS) {
      const v = perms[key];
      if (v === 'allow' || v === 'deny' || v === 'ask') out.permissions[key] = v;
    }
  }
  return out;
}

function sanitizeProxyInput(raw: unknown): ProxyConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.type !== 'none' && r.type !== 'http' && r.type !== 'https' && r.type !== 'socks5') {
    return null;
  }
  const port = typeof r.port === 'number' && Number.isInteger(r.port) ? r.port : 0;
  if (port < 0 || port > 65535) return null;
  return {
    type: r.type,
    host: isBoundedString(r.host, 253) ? r.host.trim() : '',
    port,
    username: isBoundedString(r.username, 256) && r.username.trim() ? r.username.trim() : undefined,
    // undefined = keep stored password, '' = clear, string = replace.
    password: r.password === undefined ? undefined : isBoundedString(r.password, 1024) ? r.password : undefined,
    proxyOnly: r.proxyOnly === true,
    bypassList: isBoundedString(r.bypassList, 512) && r.bypassList.trim() ? r.bypassList.trim() : '<local>',
  };
}

async function setPrivacyInternal(
  profileId: string,
  privacy: unknown,
): Promise<void> {
  const profile = getProfile(profileId);
  if (!profile) return;
  const clean = sanitizePrivacyInput(privacy, profile.privacy);
  const patch = sanitizeProfilePatch({ privacy: clean });
  if (!patch.privacy) return;
  const jsChanged =
    patch.privacy.javascriptEnabled !== profile.privacy.javascriptEnabled;
  profile.privacy = patch.privacy;
  saveStore();
  const sess = ensureSession(profile);
  sess.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));
  for (const tab of tabs.values()) {
    if (tab.profileId === profileId) {
      tab.view.webContents.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));
    }
  }
  // javascriptEnabled is a webPreferences flag, so tabs must be recreated.
  // (WebRTC policy and Secure DNS are startup switches — see top of file;
  // they apply on next launch.)
  if (jsChanged) recreateProfileTabs(profileId);
  broadcastState();
}

async function setProxyInternal(
  profileId: string,
  rawCfg: unknown,
): Promise<{ ok: boolean; message: string }> {
  const profile = getProfile(profileId);
  if (!profile) return { ok: false, message: 'Profile not found.' };
  const cfg = sanitizeProxyInput(rawCfg);
  if (!cfg) return { ok: false, message: 'Invalid proxy configuration.' };
  if (cfg.type !== 'none') {
    const invalid = validateProxy(cfg);
    if (invalid) return { ok: false, message: invalid };
  }
  const previousEnc = profile.proxy.passwordEnc;
  profile.proxy = {
    type: cfg.type,
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
    // undefined = keep stored password, '' = clear it, string = replace it.
    // ProfileStore.save() encrypts via safeStorage; plaintext never persists.
    password: cfg.password,
    passwordEnc: cfg.password === undefined ? previousEnc : undefined,
    hasPassword:
      cfg.password === undefined ? !!previousEnc : cfg.password.length > 0,
    proxyOnly: !!cfg.proxyOnly,
    bypassList: cfg.bypassList ?? '<local>',
  };
  saveStore();
  proxyApplied.add(profileId);
  ensureSession(profile);
  return applyProxy(profile);
}

async function deleteProfileInternal(
  profileId: unknown,
): Promise<{ ok: boolean; error?: string }> {
  if (!isValidId(profileId)) return { ok: false, error: 'Invalid profile id.' };
  if (store.data.profiles.length <= 1) {
    return { ok: false, error: 'Veil needs at least one profile.' };
  }
  const profile = getProfile(profileId);
  if (!profile) return { ok: false, error: 'Profile not found.' };

  // Close the profile's tabs first so nothing keeps its session alive.
  for (const tab of [...tabs.values()]) {
    if (tab.profileId === profileId) destroyTab(tab, false);
  }
  // Wipe site data at the storage level (cookies, cache, localStorage, ...).
  try {
    const sess = session.fromPartition(partitionForProfile(profileId));
    await sess.clearStorageData();
    await sess.clearCache();
    await sess.clearAuthCache();
  } catch {
    /* profile record removal below still proceeds; data is orphaned, not shared */
  }
  forgetProfileSession(profileId);
  downloadManager.forgetProfile(profileId);
  store.deleteProfileData(profileId);
  store.data.profiles = store.data.profiles.filter((p) => p.id !== profileId);
  proxyStatus.delete(profileId);
  blockedTrackers.delete(profileId);
  proxyApplied.delete(profileId);
  if (store.data.activeProfileId === profileId) {
    store.data.activeProfileId = store.data.profiles[0].id;
  }
  store.data.downloads = downloadManager
    .list()
    .filter((d) => d.profileId !== profileId);
  saveStore();
  for (const rec of windows.values()) {
    if (![...tabs.values()].some((t) => t.windowId === rec.win.id)) {
      createTab(rec, store.data.activeProfileId, HOME_URL);
    }
    layoutWindow(rec);
  }
  broadcastState();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// v0.3 AdsPower-style operations (batch/duplicate/cookies/fingerprint/API)
// ---------------------------------------------------------------------------

function touchProfile(profile: StoredProfile): void {
  profile.lastOpenedAt = Date.now();
  scheduleSave();
}

function startupUrlFor(profile: StoredProfile): string {
  const url = profile.startupUrl?.trim();
  return url && isAllowedNavigation(url) && url !== HOME_URL ? url : HOME_URL;
}

function createOneProfile(
  name: string,
  icon: string,
  color: string,
  group?: string,
): StoredProfile {
  const profile = createProfileRecord(name, icon, color, randomUUID(), Date.now()) as StoredProfile;
  // Each new profile gets its own randomized fingerprint (AdsPower-style),
  // not the neutral migration default.
  profile.fingerprint = randomFingerprint();
  if (group) profile.group = group;
  store.data.profiles.push(profile);
  ensureSession(profile);
  return profile;
}

function batchCreateProfilesInternal(
  count: unknown,
  prefix: unknown,
  group: unknown,
): { ok: boolean; created?: number; error?: string } {
  const wanted = typeof count === 'number' && Number.isFinite(count)
    ? Math.max(1, Math.min(50, Math.floor(count)))
    : 0;
  if (!wanted) return { ok: false, created: 0, error: 'Count must be between 1 and 50.' };
  const max = getEntitlement().maxProfiles;
  const remaining = max - store.data.profiles.length;
  if (remaining <= 0) {
    return {
      ok: false,
      created: 0,
      error: `Profile limit reached (${max} on your plan). Delete a profile or upgrade to Premium.`,
    };
  }
  const base = isBoundedString(prefix, 60) && prefix.trim() ? prefix.trim() : 'Profile';
  const cleanGroup = isBoundedString(group, 60) && group.trim() ? group.trim() : undefined;
  const toCreate = Math.min(wanted, remaining);
  // Numbering continues past existing "<prefix> N" names to avoid duplicates.
  let next = 1;
  const names = new Set(store.data.profiles.map((p) => p.name));
  for (let i = 0; i < toCreate; i++) {
    while (names.has(`${base} ${next}`)) next++;
    const name = `${base} ${next++}`;
    names.add(name);
    createOneProfile(name, '●', '#6d5df6', cleanGroup);
  }
  saveStore();
  broadcastState();
  return toCreate < wanted
    ? {
        ok: true,
        created: toCreate,
        error: `Created ${toCreate} of ${wanted}: plan limit is ${max} profiles.`,
      }
    : { ok: true, created: toCreate };
}

function duplicateProfileInternal(id: unknown): { ok: boolean; id?: string; error?: string } {
  if (!isValidId(id)) return { ok: false, error: 'Invalid profile id.' };
  const source = getProfile(id);
  if (!source) return { ok: false, error: 'Profile not found.' };
  const check = canCreateProfile(store.data.profiles.length, getEntitlement());
  if (!check.ok) return { ok: false, error: check.error };
  // Settings/fingerprint/proxy config are copied; cookies, cache, history
  // and logins are NOT — the copy starts with a fresh, empty partition.
  const copy = JSON.parse(JSON.stringify(source)) as StoredProfile;
  copy.id = randomUUID();
  copy.name = `${source.name} copy`.slice(0, 80);
  copy.createdAt = Date.now();
  delete copy.lastOpenedAt;
  delete copy.proxy.password; // plaintext never copied; encrypted passwordEnc is
  if (copy.fingerprint) {
    // Same fingerprint values, fresh noise seed so canvas/audio differ.
    copy.fingerprint = { ...copy.fingerprint, seed: randomUUID() };
  } else {
    copy.fingerprint = randomFingerprint();
  }
  store.data.profiles.push(copy);
  saveStore();
  ensureSession(copy);
  broadcastState();
  return { ok: true, id: copy.id };
}

async function exportCookiesInternal(
  profileId: unknown,
): Promise<{ ok: boolean; json?: string; error?: string }> {
  if (!isValidId(profileId) || !getProfile(profileId)) {
    return { ok: false, error: 'Profile not found.' };
  }
  try {
    const sess = session.fromPartition(partitionForProfile(profileId));
    const cookies = await sess.cookies.get({});
    const out = cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      session: c.session,
      expirationDate: c.expirationDate,
      sameSite: c.sameSite,
    }));
    return { ok: true, json: JSON.stringify(out, null, 2) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Cookie export failed.' };
  }
}

async function importCookiesInternal(
  profileId: unknown,
  json: unknown,
): Promise<{ ok: boolean; imported?: number; error?: string }> {
  if (!isValidId(profileId) || !getProfile(profileId)) {
    return { ok: false, imported: 0, error: 'Profile not found.' };
  }
  if (!isBoundedString(json, 2 * 1024 * 1024)) {
    return { ok: false, imported: 0, error: 'Cookie JSON is missing or too large (2 MB max).' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, imported: 0, error: 'Invalid JSON. Paste a cookie array exported from Veil.' };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, imported: 0, error: 'Expected a JSON array of cookies.' };
  }
  const sess = session.fromPartition(partitionForProfile(profileId));
  let imported = 0;
  let skipped = 0;
  for (const raw of parsed.slice(0, 5000)) {
    try {
      if (!raw || typeof raw !== 'object') { skipped++; continue; }
      const c = raw as Record<string, unknown>;
      const name = isBoundedString(c.name, 256) ? c.name : '';
      const value = isBoundedString(c.value, 8192) ? c.value : null;
      const domain = isBoundedString(c.domain, 253) ? c.domain.replace(/^\./, '') : '';
      const pathValue = isBoundedString(c.path, 512) && c.path.startsWith('/') ? c.path : '/';
      if (!name || value === null || !/^[A-Za-z0-9.-]+$/.test(domain)) { skipped++; continue; }
      const secure = c.secure === true;
      const sameSite = ['unspecified', 'no_restriction', 'lax', 'strict'].includes(String(c.sameSite))
        ? (c.sameSite as 'unspecified' | 'no_restriction' | 'lax' | 'strict')
        : undefined;
      const expirationDate =
        typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
          && c.expirationDate > Date.now() / 1000
          ? c.expirationDate
          : undefined;
      await sess.cookies.set({
        url: `https://${domain}${pathValue}`,
        name,
        value,
        domain: typeof c.domain === 'string' && c.domain.startsWith('.') ? c.domain : undefined,
        path: pathValue,
        secure,
        httpOnly: c.httpOnly === true,
        expirationDate,
        sameSite,
      });
      imported++;
    } catch {
      skipped++;
    }
  }
  broadcastState();
  if (imported === 0 && parsed.length > 0) {
    return { ok: false, imported: 0, error: `No cookies imported (${skipped} invalid entries).` };
  }
  return {
    ok: true,
    imported,
    ...(skipped > 0 ? { error: `${skipped} invalid entries skipped.` } : {}),
  };
}

function regenerateFingerprintInternal(profileId: unknown): void {
  if (!isValidId(profileId)) return;
  const profile = getProfile(profileId);
  if (!profile) return;
  profile.fingerprint = randomFingerprint();
  saveStore();
  ensureSession(profile);
  // Reapply to open tabs: new UA now, reload so the injected script and
  // Accept-Language take effect (a live page keeps its old values until then).
  for (const tab of tabs.values()) {
    if (tab.profileId !== profileId || tab.view.webContents.isDestroyed()) continue;
    tab.view.webContents.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));
    if (tab.url && tab.url !== HOME_URL) tab.view.webContents.reload();
  }
  broadcastState();
}

// --- Local automation API ---------------------------------------------------

function apiServerStatus(): ApiServerStatus {
  const status = apiServer?.status();
  return {
    enabled: status?.enabled ?? false,
    port: status?.port ?? 50325,
    token: store ? store.apiToken : '',
  };
}

function ensureApiServer(): VeilApiServer {
  if (apiServer) return apiServer;
  apiServer = new VeilApiServer(
    {
      listProfiles: async () =>
        store.publicProfiles().map((p) => ({
          id: p.id,
          name: p.name,
          group: p.group ?? 'Default',
          tags: p.tags ?? [],
          lastOpenedAt: p.lastOpenedAt ?? null,
          proxy: { type: p.proxy.type, host: p.proxy.host, port: p.proxy.port },
          fingerprint: p.fingerprint
            ? {
                platform: p.fingerprint.platform,
                language: p.fingerprint.language,
                timezone: p.fingerprint.timezone,
              }
            : null,
        })),
      createProfile: async ({ name, group }) => {
        const check = canCreateProfile(store.data.profiles.length, getEntitlement());
        if (!check.ok) return { ok: false, error: check.error };
        const profile = createOneProfile(name, '●', '#6d5df6', group);
        saveStore();
        broadcastState();
        return { ok: true, id: profile.id, name: profile.name, group: profile.group ?? 'Default' };
      },
      startProfile: async (id, url) => {
        const profile = getProfile(id);
        if (!profile) return { ok: false, error: 'Profile not found.' };
        store.data.activeProfileId = id;
        touchProfile(profile);
        saveStore();
        ensureSession(profile);
        let rec = focusedWindowRecord();
        if (!rec) {
          createWindow(id);
          rec = focusedWindowRecord();
        }
        if (!rec) return { ok: false, error: 'No window available.' };
        if (rec.win.isMinimized()) rec.win.restore();
        rec.win.focus();
        const existing = [...tabs.values()]
          .filter((t) => t.windowId === rec.win.id && t.profileId === id)
          .pop();
        const target = url && isAllowedNavigation(url) ? url : startupUrlFor(profile);
        const tab = existing ?? createTab(rec, id, target);
        if (existing) {
          selectTabInternal(rec, existing.id);
          if (url && isAllowedNavigation(url)) navigateTab(existing, url);
        }
        broadcastState();
        return { ok: true, id, tabId: tab.id, url: tab.url };
      },
      stopProfile: async (id) => {
        if (!getProfile(id)) return { ok: false, error: 'Profile not found.' };
        const mine = [...tabs.values()].filter((t) => t.profileId === id);
        for (const tab of mine) closeTabInternal(tab);
        broadcastState();
        return { ok: true, id, closedTabs: mine.length };
      },
      getCookies: async (id) => {
        const result = await exportCookiesInternal(id);
        if (!result.ok || !result.json) return { ok: false, error: result.error ?? 'Export failed.' };
        return { ok: true, cookies: JSON.parse(result.json) as unknown };
      },
    },
    () => store.apiToken,
  );
  return apiServer;
}

async function setApiServerInternal(enabled: boolean): Promise<ApiServerStatus> {
  const server = ensureApiServer();
  if (enabled) {
    const result = await server.start();
    store.setApiEnabled(result.ok);
    if (!result.ok) logError('apiServer.start', new Error(result.error ?? 'start failed'));
  } else {
    await server.stop();
    store.setApiEnabled(false);
  }
  broadcastState();
  return apiServerStatus();
}

// ---------------------------------------------------------------------------
// IPC handlers (channels per docs/CONTRACT.md / VeilApi)
// ---------------------------------------------------------------------------

function senderWindow(event: IpcMainInvokeEvent): WindowRecord | undefined {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win ? windows.get(win.id) : undefined;
}

const IPC_FALLBACKS: Record<string, unknown> = {
  'veil:createProfile': { ok: false, error: 'Something went wrong creating the profile.' },
  'veil:updateProfile': { ok: false, error: 'Something went wrong updating the profile.' },
  'veil:deleteProfile': { ok: false, error: 'Something went wrong deleting the profile.' },
  'veil:setProxy': { ok: false, message: 'Something went wrong saving the proxy.' },
  'veil:testProxy': { ok: false, message: 'Proxy test failed unexpectedly.' },
  'veil:batchCreateProfiles': { ok: false, created: 0, error: 'Batch create failed unexpectedly.' },
  'veil:duplicateProfile': { ok: false, error: 'Duplicate failed unexpectedly.' },
  'veil:exportCookies': { ok: false, error: 'Cookie export failed unexpectedly.' },
  'veil:importCookies': { ok: false, imported: 0, error: 'Cookie import failed unexpectedly.' },
  'veil:activateLicense': {
    tier: 'free', maxProfiles: 2, valid: false, reason: 'License check failed unexpectedly.',
  },
};

/**
 * Register an IPC handler with: (1) trusted-sender check — only our own
 * window renderer (never a web page) may call; (2) try/catch so a handler
 * bug logs locally and returns a typed fallback instead of an unhandled
 * rejection crashing the renderer call. getState rethrows (no safe fake).
 */
function safeHandle(
  channel: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fn: (event: IpcMainInvokeEvent, ...args: any[]) => unknown,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    const trusted = [...windows.values()].some(
      (rec) => !rec.win.isDestroyed() && rec.win.webContents.id === event.sender.id,
    );
    if (!trusted) {
      logError('ipc.untrustedSender', new Error(`Blocked ${channel} from unknown sender`));
      const fb = IPC_FALLBACKS[channel];
      return fb && typeof fb === 'object' ? { ...(fb as object) } : undefined;
    }
    try {
      return await fn(event, ...args);
    } catch (err) {
      logError(`ipc.${channel}`, err);
      if (channel === 'veil:getState') throw err;
      const fb = IPC_FALLBACKS[channel];
      return fb && typeof fb === 'object' ? { ...(fb as object) } : undefined;
    }
  });
}

function registerIpc(): void {
  safeHandle('veil:getState', (event) => {
    const rec = senderWindow(event);
    return buildState(rec?.win.id);
  });

  safeHandle('veil:navigate', (_event, tabId: unknown, input: unknown) => {
    const tab = isValidId(tabId) ? tabs.get(tabId) : undefined;
    if (tab && isBoundedString(input, 8192) && input.trim()) {
      navigateTab(tab, normalizeInput(input));
    }
  });

  safeHandle(
    'veil:newTab',
    (event, profileId?: unknown, url?: unknown) => {
      const rec = senderWindow(event) ?? focusedWindowRecord();
      if (!rec) return;
      const profile =
        (isValidId(profileId) && getProfile(profileId)) || activeProfile();
      createTab(
        rec,
        profile.id,
        isBoundedString(url, 8192) && url.trim() ? normalizeInput(url) : HOME_URL,
      );
    },
  );

  safeHandle('veil:closeTab', (_event, tabId: unknown) => {
    const tab = isValidId(tabId) ? tabs.get(tabId) : undefined;
    if (tab) closeTabInternal(tab);
  });

  safeHandle('veil:selectTab', (_event, tabId: unknown) => {
    const tab = isValidId(tabId) ? tabs.get(tabId) : undefined;
    if (!tab) return;
    const rec = windows.get(tab.windowId);
    if (!rec) return;
    if (rec.win.isMinimized()) rec.win.restore();
    rec.win.focus();
    selectTabInternal(rec, tab.id);
  });

  safeHandle('veil:back', (_event, tabId: unknown) => {
    const wc = isValidId(tabId) ? tabs.get(tabId)?.view.webContents : undefined;
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  });
  safeHandle('veil:forward', (_event, tabId: unknown) => {
    const wc = isValidId(tabId) ? tabs.get(tabId)?.view.webContents : undefined;
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  });
  safeHandle('veil:reload', (_event, tabId: unknown) => {
    if (isValidId(tabId)) tabs.get(tabId)?.view.webContents.reload();
  });
  safeHandle('veil:stop', (_event, tabId: unknown) => {
    if (isValidId(tabId)) tabs.get(tabId)?.view.webContents.stop();
  });

  safeHandle(
    'veil:createProfile',
    (_event, name: unknown, icon: unknown, color: unknown) => {
      const check = canCreateProfile(store.data.profiles.length, getEntitlement());
      if (!check.ok) return { ok: false, error: check.error };
      createOneProfile(
        isBoundedString(name, 200) && name.trim() ? name : 'Profile',
        isBoundedString(icon, 16) && icon.trim() ? icon : '●',
        isBoundedString(color, 32) && color.trim() ? color : '#6d5df6',
      );
      saveStore();
      broadcastState();
      return { ok: true };
    },
  );

  safeHandle(
    'veil:updateProfile',
    async (_event, id: unknown, patch: unknown) => {
      if (!isValidId(id)) return { ok: false, error: 'Invalid profile id.' };
      const profile = getProfile(id);
      if (!profile) return { ok: false, error: 'Profile not found.' };
      const clean = sanitizeProfilePatch((patch ?? {}) as Partial<Profile>);
      if (clean.name !== undefined) profile.name = clean.name;
      if (clean.icon !== undefined) profile.icon = clean.icon;
      if (clean.color !== undefined) profile.color = clean.color;
      if ('downloadDir' in clean) profile.downloadDir = clean.downloadDir;
      if (clean.group !== undefined) profile.group = clean.group;
      if (clean.tags !== undefined) profile.tags = clean.tags;
      if (clean.notes !== undefined) profile.notes = clean.notes;
      if ('startupUrl' in clean) profile.startupUrl = clean.startupUrl;
      if (clean.fingerprint !== undefined) {
        profile.fingerprint = clean.fingerprint;
        for (const tab of tabs.values()) {
          if (tab.profileId === id && !tab.view.webContents.isDestroyed()) {
            tab.view.webContents.setUserAgent(effectiveUserAgent(profile, defaultUserAgent));
          }
        }
      }
      saveStore();
      if (clean.privacy) await setPrivacyInternal(id, clean.privacy);
      if (clean.proxy) await setProxyInternal(id, clean.proxy);
      // Refresh download routing for the (possibly renamed) profile.
      ensureSession(profile);
      broadcastState();
      return { ok: true };
    },
  );

  safeHandle('veil:deleteProfile', (_event, id: unknown) =>
    deleteProfileInternal(id),
  );

  safeHandle('veil:selectProfile', (event, id: unknown) => {
    const profile = isValidId(id) ? getProfile(id) : undefined;
    const rec = senderWindow(event) ?? focusedWindowRecord();
    if (!profile || !rec || !isValidId(id)) return;
    store.data.activeProfileId = id;
    touchProfile(profile);
    saveStore();
    ensureSession(profile);
    const existing = [...tabs.values()]
      .filter((t) => t.windowId === rec.win.id && t.profileId === id)
      .pop();
    if (existing) selectTabInternal(rec, existing.id);
    else createTab(rec, id, startupUrlFor(profile));
    broadcastState();
  });

  safeHandle(
    'veil:setPrivacy',
    (_event, profileId: unknown, privacy: unknown) =>
      isValidId(profileId) ? setPrivacyInternal(profileId, privacy) : undefined,
  );

  safeHandle(
    'veil:setProxy',
    (_event, profileId: unknown, proxy: unknown) =>
      isValidId(profileId)
        ? setProxyInternal(profileId, proxy)
        : { ok: false, message: 'Invalid profile id.' },
  );

  safeHandle('veil:testProxy', async (_event, profileId: unknown) => {
    const profile = isValidId(profileId) ? getProfile(profileId) : undefined;
    if (!profile) return { ok: false, message: 'Profile not found.' };
    if (profile.proxy.type === 'none') {
      const result = {
        ok: true,
        message: profile.proxy.proxyOnly
          ? 'No proxy is configured, but proxy-only browsing is on: navigation is blocked until a proxy is set.'
          : 'No proxy configured — this profile connects directly.',
      };
      proxyStatus.set(profile.id, { ...result, checkedAt: Date.now() });
      broadcastState();
      return result;
    }
    const cfg = profileWithProxyPassword(profile).proxy;
    const result = await testProxyConnection(cfg, cfg.password);
    proxyStatus.set(profile.id, {
      ok: result.ok,
      message: result.message,
      checkedAt: Date.now(),
    });
    // A failed test in proxy-only mode must immediately fail closed.
    if (!result.ok && profile.proxy.proxyOnly) await applyProxy(profile);
    broadcastState();
    return { ok: result.ok, message: result.message };
  });

  safeHandle('veil:addBookmark', (_event, tabId: unknown) => {
    const tab = isValidId(tabId) ? tabs.get(tabId) : undefined;
    if (!tab || !/^https?:\/\//i.test(tab.url)) return;
    const exists = store.data.bookmarks.some(
      (b) => b.profileId === tab.profileId && b.url === tab.url,
    );
    if (!exists) {
      store.data.bookmarks.push({
        id: randomUUID(),
        profileId: tab.profileId,
        url: tab.url,
        title: tab.title || tab.url,
        createdAt: Date.now(),
      });
      saveStore();
    }
    broadcastState();
  });

  safeHandle('veil:removeBookmark', (_event, id: unknown) => {
    if (!isValidId(id)) return;
    store.data.bookmarks = store.data.bookmarks.filter((b) => b.id !== id);
    saveStore();
    broadcastState();
  });

  safeHandle('veil:clearHistory', (_event, profileId: unknown) => {
    if (!isValidId(profileId) || !getProfile(profileId)) return;
    store.data.history = store.data.history.filter(
      (h) => h.profileId !== profileId,
    );
    saveStore();
    broadcastState();
  });

  safeHandle('veil:clearSiteData', async (_event, profileId: unknown) => {
    if (!isValidId(profileId) || !getProfile(profileId)) return;
    const sess = session.fromPartition(partitionForProfile(profileId));
    await sess.clearStorageData();
    await sess.clearCache();
    await sess.clearAuthCache();
    broadcastState();
  });

  safeHandle(
    'veil:downloadAction',
    (_event, id: unknown, action: unknown) => {
      const allowed = ['pause', 'resume', 'cancel', 'open', 'showInFolder'] as const;
      if (!isValidId(id) || !allowed.includes(action as (typeof allowed)[number])) return;
      downloadManager.action(id, action as (typeof allowed)[number]);
      broadcastState();
    },
  );

  safeHandle('veil:setTheme', (_event, theme: unknown) => {
    store.data.theme = theme === 'light' ? 'light' : 'dark';
    saveStore();
    broadcastState();
  });

  safeHandle('veil:activateLicense', (_event, licenseKey: unknown) => {
    const entitlement = verifyLicense(
      isBoundedString(licenseKey, 8192) ? licenseKey.trim() : '',
      EMBEDDED_PUBLIC_KEY_PEM,
    );
    // Only a cryptographically verified premium token is ever persisted;
    // there is no editable local "premium" flag to flip.
    if (entitlement.valid && entitlement.tier === 'premium') {
      store.data.licenseToken = (licenseKey as string).trim();
      saveStore();
    }
    broadcastState();
    return entitlement;
  });

  safeHandle('veil:openExternal', async (_event, url: unknown) => {
    if (isBoundedString(url, 8192) && isSafeExternalUrl(url)) {
      await shell.openExternal(url);
    }
  });

  safeHandle('veil:setChromeHeight', (event, px: unknown) => {
    const rec = senderWindow(event);
    if (!rec || typeof px !== 'number' || !Number.isFinite(px)) return;
    rec.chromeHeight = Math.max(0, Math.min(Math.round(px), 10000));
    layoutWindow(rec);
  });

  safeHandle('veil:newWindow', () => {
    createWindow(store.data.activeProfileId);
  });

  safeHandle('veil:batchCreateProfiles', (_event, count: unknown, prefix: unknown, group: unknown) =>
    batchCreateProfilesInternal(count, prefix, group),
  );
  safeHandle('veil:duplicateProfile', (_event, id: unknown) => duplicateProfileInternal(id));
  safeHandle('veil:exportCookies', (_event, profileId: unknown) =>
    exportCookiesInternal(profileId),
  );
  safeHandle('veil:importCookies', (_event, profileId: unknown, json: unknown) =>
    importCookiesInternal(profileId, json),
  );
  safeHandle('veil:setApiServer', (_event, enabled: unknown) =>
    setApiServerInternal(enabled === true),
  );
  safeHandle('veil:regenerateFingerprint', (_event, profileId: unknown) => {
    regenerateFingerprintInternal(profileId);
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const rec = focusedWindowRecord();
    if (rec) {
      if (rec.win.isMinimized()) rec.win.restore();
      rec.win.focus();
    } else if (store) {
      createWindow(store.data.activeProfileId);
    }
  });

  // Default-deny hardening for every web contents we create.
  app.on('web-contents-created', (_event, contents: WebContents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    // Tab contents replace this handler in wireTabEvents; the renderer and
    // anything unexpected keep the deny.
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  // Certificate errors: never bypass. Explicit deny, no details logged.
  app.on('certificate-error', (event, _contents, _url, _error, _cert, callback) => {
    event.preventDefault();
    callback(false);
  });

  // Proxy authentication: answer only proxy challenges, only with the
  // credentials stored (encrypted) for the profile that owns the session.
  app.on('login', (event, webContents, _request, authInfo, callback) => {
    if (!authInfo.isProxy) return; // site auth: let Chromium prompt normally
    event.preventDefault();
    const tab = [...tabs.values()].find(
      (t) => t.view.webContents.id === webContents.id,
    );
    const profile = tab ? getProfile(tab.profileId) : undefined;
    const username = profile?.proxy.username;
    const password = profile ? store.getProxyPassword(profile.id) : undefined;
    if (username && password !== undefined) callback(username, password);
    else callback();
  });

  void app.whenReady().then(() => {
    store = new ProfileStore(app.getPath('userData'));
    store.load();
    defaultUserAgent = session.defaultSession.getUserAgent();

    downloadManager = new DownloadManager(() => {
      // Persist download metadata (throttled: a long download emitting
      // progress must not postpone the write forever) and refresh the UI.
      if (!downloadSaveTimer) downloadSaveTimer = setTimeout(() => {
        downloadSaveTimer = null;
        store.data.downloads = downloadManager.list().slice(0, 200);
        saveStore();
      }, 500);
      if (typeof downloadSaveTimer === 'object' && 'unref' in downloadSaveTimer) {
        downloadSaveTimer.unref();
      }
      broadcastState();
    });
    downloadManager.restore(store.data.downloads);

    // Configure every profile session up front so proxy/privacy enforcement
    // is in place before the first navigation in any profile.
    for (const profile of store.data.profiles) ensureSession(profile);

    registerIpc();
    buildMenu();
    createWindow(store.data.activeProfileId);
    if (store.apiEnabled) {
      void setApiServerInternal(true).catch((err) => logError('apiServer.autostart', err));
    }
    broadcastState();
    // Non-blocking update check shortly after startup.
    const updateTimer = setTimeout(() => { void checkForUpdate(); }, 5000);
    if (typeof updateTimer === 'object' && 'unref' in updateTimer) updateTimer.unref();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(store.data.activeProfileId);
      }
    });
  }).catch((err) => {
    logError('startup', err);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('child-process-gone', (_event, details) => {
    logError(
      'childProcessGone',
      new Error(`type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`),
    );
  });

  app.on('before-quit', () => {
    // Flush every pending debounced write so no history/download metadata
    // is lost on shutdown, and stop timers firing into a quitting app.
    if (broadcastTimer) clearTimeout(broadcastTimer);
    if (downloadSaveTimer) clearTimeout(downloadSaveTimer);
    broadcastTimer = null;
    downloadSaveTimer = null;
    if (store && downloadManager) {
      store.data.downloads = downloadManager.list().slice(0, 200);
    }
    if (store) flushSave();
    if (apiServer) void apiServer.stop();
  });
}
