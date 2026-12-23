// Per-profile session privacy + proxy enforcement.
//
// Electron allows exactly ONE listener per webRequest event per session, and
// registering a new one replaces the old. So handlers are registered once per
// Session object and read a mutable per-profile config map on every request:
// applyPrivacyToSession() just updates the map (and UA / permission handlers,
// which are safely replaceable), so privacy changes take effect immediately
// without re-registering webRequest listeners or recreating the session.
//
// Certificate validation is intentionally left at Chromium's default: no
// setCertificateVerifyProc, no TLS bypass anywhere in this file.

import * as net from 'node:net';
import * as tls from 'node:tls';
import type { Session, WebContents } from 'electron';
import type { FingerprintConfig, PrivacyConfig, Profile, ProxyConfig } from '../shared/types';
import { buildInjectionScript } from '../core/fingerprint';
import { isTrackerUrl, shouldBlockThirdPartyCookie } from '../core/privacy';
import { buildProxyRules, resolveEffectiveProxy, validateProxy } from '../core/proxy';

export interface ProxyTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
}

interface SessionPrivacyState {
  profileId: string;
  privacy: PrivacyConfig;
  fingerprint?: FingerprintConfig;
  onTrackerBlocked: (profileId: string) => void;
  defaultUserAgent: string | null;
}

const LANGUAGE_TAG_RE = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/;

/** Accept-Language value from fingerprint languages, e.g. "en-US,en;q=0.9". */
export function acceptLanguageFor(fp: FingerprintConfig | undefined): string {
  if (!fp) return '';
  const langs = (fp.languages?.length ? fp.languages : [fp.language])
    .filter((l): l is string => typeof l === 'string' && LANGUAGE_TAG_RE.test(l.trim()))
    .map((l) => l.trim())
    .slice(0, 8);
  return langs
    .map((l, i) => (i === 0 ? l : `${l};q=${Math.max(0.1, 1 - i * 0.1).toFixed(1)}`))
    .join(',');
}

/** Effective UA: fingerprint UA wins, then privacy UA, then Chromium default. */
export function effectiveUserAgent(
  profile: Profile,
  defaultUserAgent: string,
): string {
  const fpUa = profile.fingerprint?.userAgent?.trim();
  if (fpUa) return fpUa.replace(/[\r\n]/g, ' ');
  const privacyUa = profile.privacy?.userAgent?.trim();
  if (privacyUa) return privacyUa.replace(/[\r\n]/g, ' ');
  return defaultUserAgent;
}

/**
 * Inject the fingerprint script into a page (main world). Called on
 * dom-ready for every navigation; the script's own guard makes repeat
 * injection in the same document a no-op. Honest limitation: dom-ready
 * injection races early page scripts, which may read real values first —
 * there is no preload in web pages by design.
 */
export function injectFingerprint(wc: WebContents, profile: Profile): void {
  if (!profile.fingerprint || wc.isDestroyed()) return;
  wc.executeJavaScript(buildInjectionScript(profile.fingerprint), true).catch(() => {
    /* page navigated away; reapplies on next dom-ready */
  });
}

/** Mutable config, keyed by profileId (one partition/session per profile). */
const stateByProfile = new Map<string, SessionPrivacyState>();
/** Which profile a given Session object currently serves (mutable holder). */
const profileOfSession = new WeakMap<Session, { profileId: string }>();
/** Sessions whose webRequest handlers are already registered. */
const registeredSessions = new WeakSet<Session>();

/**
 * Drop all per-profile session state. MUST be called by main when a profile
 * is deleted, otherwise stateByProfile grows by one entry per deleted
 * profile for the life of the process (and a recreated profile reusing the
 * id would inherit the deleted profile's privacy config / default UA).
 */
export function forgetProfileSession(profileId: string): void {
  stateByProfile.delete(profileId);
}

function stateFor(sess: Session): SessionPrivacyState | undefined {
  const holder = profileOfSession.get(sess);
  return holder ? stateByProfile.get(holder.profileId) : undefined;
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    h === '0.0.0.0' ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

/**
 * Permission decision for a profile.
 * 'allow' -> granted, 'deny' -> refused. 'ask' -> refused for now: there is
 * no permission-prompt UI yet, and silently granting would be the unsafe
 * default. This is documented in KNOWN_LIMITATIONS; when a prompt ships,
 * 'ask' is where it hooks in. Unconfigured low-risk, user-gesture
 * permissions (fullscreen, pointerLock) are allowed so video/presentations
 * keep working; everything else unconfigured is denied.
 */
function permissionAllowed(privacy: PrivacyConfig, permission: string): boolean {
  const key = permission === 'midiSysex' ? 'midi' : permission;
  const setting = privacy.permissions?.[key];
  if (setting === 'allow') return true;
  if (setting === 'deny' || setting === 'ask') return false;
  return permission === 'fullscreen' || permission === 'pointerLock';
}

export function applyPrivacyToSession(
  sess: Session,
  profile: Profile,
  onTrackerBlocked: (profileId: string) => void,
): void {
  const existing = stateByProfile.get(profile.id);
  const state: SessionPrivacyState = existing ?? {
    profileId: profile.id,
    privacy: profile.privacy,
    onTrackerBlocked,
    defaultUserAgent: null,
  };
  // Clone so later renderer/main mutations of the profile object cannot
  // change enforcement without an explicit re-apply.
  const incoming = (profile.privacy ?? {}) as Partial<PrivacyConfig>;
  state.privacy = {
    ...incoming,
    permissions: { ...(incoming.permissions ?? {}) },
  } as PrivacyConfig;
  state.onTrackerBlocked = onTrackerBlocked;
  // Clone fingerprint too: header/UA enforcement reads this map per request.
  state.fingerprint = profile.fingerprint
    ? { ...profile.fingerprint, languages: [...(profile.fingerprint.languages ?? [])] }
    : undefined;
  stateByProfile.set(profile.id, state);

  const holder = profileOfSession.get(sess) ?? { profileId: profile.id };
  holder.profileId = profile.id;
  profileOfSession.set(sess, holder);

  // User-Agent: remember Chromium's default once so clearing the custom UA
  // restores it instead of sending an empty UA.
  if (state.defaultUserAgent === null) {
    try { state.defaultUserAgent = sess.getUserAgent(); } catch { state.defaultUserAgent = ''; }
  }
  const effectiveUa = effectiveUserAgent(profile, state.defaultUserAgent);
  try {
    if (effectiveUa) sess.setUserAgent(effectiveUa);
  } catch { /* UA is best-effort; never break session setup over it */ }

  // Permission handlers are replaceable, so (re)install them on every apply;
  // they read the mutable map, so they always see the latest config.
  sess.setPermissionRequestHandler((_wc, permission, callback) => {
    let answered = false;
    const answer = (granted: boolean) => {
      if (answered) return;
      answered = true;
      try { callback(granted); } catch { /* renderer gone */ }
    };
    try {
      const s = stateFor(sess);
      answer(s ? permissionAllowed(s.privacy, permission) : false);
    } catch {
      answer(false); // fail closed on any internal error
    }
  });
  sess.setPermissionCheckHandler((_wc, permission) => {
    try {
      const s = stateFor(sess);
      return s ? permissionAllowed(s.privacy, permission) : false;
    } catch {
      return false;
    }
  });

  if (registeredSessions.has(sess)) return;
  registeredSessions.add(sess);

  sess.webRequest.onBeforeRequest((details, rawCallback) => {
    let called = false;
    const callback = (response: object) => {
      if (called) return;
      called = true;
      rawCallback(response as never);
    };
    try {
      const s = stateFor(sess);
      if (!s) return callback({});
      const cfg = s.privacy;

      if (cfg.httpsOnly && details.resourceType === 'mainFrame') {
        let parsed: URL | null = null;
        try { parsed = new URL(details.url); } catch { parsed = null; }
        if (parsed && parsed.protocol === 'http:' && !isLocalHostname(parsed.hostname)) {
          // Cancel rather than silently upgrade here; the navigation layer
          // surfaces the failure. Localhost stays usable for development.
          return callback({ cancel: true });
        }
      }

      // Tracking protection blocks subresource requests to known trackers.
      // A main-frame navigation the user explicitly typed is not blocked.
      if (
        cfg.trackingProtection &&
        details.resourceType !== 'mainFrame' &&
        /^https?:|^wss?:/i.test(details.url) &&
        isTrackerUrl(details.url)
      ) {
        try { s.onTrackerBlocked(s.profileId); } catch { /* counting must not break requests */ }
        return callback({ cancel: true });
      }

      return callback({});
    } catch {
      return callback({});
    }
  });

  sess.webRequest.onBeforeSendHeaders((details, rawCallback) => {
    let called = false;
    const callback = (response: object) => {
      if (called) return;
      called = true;
      rawCallback(response as never);
    };
    try {
      const s = stateFor(sess);
      if (!s) return callback({});
      // One listener owns both header rewrites: DNT (privacy) and
      // Accept-Language (fingerprint, so header matches navigator.language).
      const wantDnt = !!s.privacy.doNotTrack;
      const wantLang = acceptLanguageFor(s.fingerprint);
      const dntKeys = Object.keys(details.requestHeaders)
        .filter((key) => key.toLowerCase() === 'dnt');
      const langKeys = Object.keys(details.requestHeaders)
        .filter((key) => key.toLowerCase() === 'accept-language');
      const dntOk = wantDnt
        ? dntKeys.length === 1 && details.requestHeaders[dntKeys[0]] === '1'
        : dntKeys.length === 0;
      const langOk = !wantLang
        || (langKeys.length === 1 && details.requestHeaders[langKeys[0]] === wantLang);
      if (dntOk && langOk) return callback({});
      const headers: Record<string, string> = { ...details.requestHeaders };
      for (const key of dntKeys) delete headers[key];
      if (wantDnt) headers['DNT'] = '1';
      if (wantLang) {
        for (const key of langKeys) delete headers[key];
        headers['Accept-Language'] = wantLang;
      }
      return callback({ requestHeaders: headers });
    } catch {
      return callback({});
    }
  });

  sess.webRequest.onHeadersReceived((details, rawCallback) => {
    let called = false;
    const callback = (response: object) => {
      if (called) return;
      called = true;
      rawCallback(response as never);
    };
    try {
      const s = stateFor(sess);
      if (!s || !details.responseHeaders) return callback({});
      // No referrer (e.g. typed navigation) => cannot prove third-party;
      // keep cookies. With a referrer, strip Set-Cookie cross-site.
      const referrer = details.referrer ?? '';
      if (!referrer || !shouldBlockThirdPartyCookie(details.url, referrer, s.privacy)) {
        return callback({});
      }
      const headers: Record<string, string[]> = {};
      let stripped = false;
      for (const [key, value] of Object.entries(details.responseHeaders)) {
        if (key.toLowerCase() === 'set-cookie') { stripped = true; continue; }
        headers[key] = value;
      }
      return callback(stripped ? { responseHeaders: headers } : {});
    } catch {
      return callback({});
    }
  });
}

/* ------------------------------------------------------------------ */
/* Proxy connection testing (real handshakes, no fake success)         */
/* ------------------------------------------------------------------ */

const TEST_TIMEOUT_MS = 6000;
const TEST_TARGET_HOST = 'example.com';
const TEST_TARGET_PORT = 443;

/** Minimal buffered reader over a socket, tolerant of split chunks. */
class BufferedSocket {
  private buf: Buffer = Buffer.alloc(0);
  private waiters: Array<() => void> = [];
  private failure: Error | null = null;
  private closed = false;

  constructor(private socket: net.Socket) {
    socket.on('data', (chunk: Buffer) => {
      if (this.buf.length + chunk.length > 65536) {
        // A handshake reply is tiny; anything beyond this is a broken or
        // hostile endpoint. Fail instead of buffering without bound.
        this.failure = new Error('Proxy sent an oversized response.');
        socket.destroy();
        this.wake();
        return;
      }
      this.buf = Buffer.concat([this.buf, chunk]);
      this.wake();
    });
    socket.on('error', (err: Error) => { this.failure = err; this.wake(); });
    socket.on('close', () => { this.closed = true; this.wake(); });
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  private waitForData(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async readExact(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      if (this.failure) throw this.failure;
      if (this.closed) throw new Error('Proxy closed the connection unexpectedly.');
      await this.waitForData();
    }
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return Buffer.from(out);
  }

  /** Read through the HTTP header terminator; returns whatever arrived if the peer closes after a status line. */
  async readHttpHeaders(maxBytes = 16384): Promise<string> {
    for (;;) {
      const text = this.buf.toString('latin1');
      const end = text.indexOf('\r\n\r\n');
      if (end !== -1) return text.slice(0, end);
      const endLf = text.indexOf('\n\n');
      if (endLf !== -1) return text.slice(0, endLf);
      if (this.buf.length > maxBytes) throw new Error('Proxy sent an oversized response.');
      if (this.failure) throw this.failure;
      if (this.closed) {
        if (text.trim().length > 0) return text;
        throw new Error('Proxy closed the connection without responding.');
      }
      await this.waitForData();
    }
  }
}

function connectToProxy(
  cfg: ProxyConfig,
  host: string,
  onSocket: (socket: net.Socket) => void,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => { if (!settled) { settled = true; reject(err); } };
    const succeed = (socket: net.Socket) => {
      if (settled) { socket.destroy(); return; }
      settled = true;
      resolve(socket);
    };

    if (cfg.type === 'https') {
      // HTTPS proxy = TLS to the proxy itself, with normal certificate
      // validation (certificate verification is never disabled).
      const socket = tls.connect({
        host,
        port: cfg.port,
        servername: net.isIP(host) ? undefined : host,
        rejectUnauthorized: true,
      });
      onSocket(socket);
      socket.once('secureConnect', () => succeed(socket));
      socket.once('error', fail);
    } else {
      const socket = net.connect({ host, port: cfg.port });
      onSocket(socket);
      socket.once('connect', () => succeed(socket));
      socket.once('error', fail);
    }
  });
}

async function testHttpProxy(
  reader: BufferedSocket,
  socket: net.Socket,
  cfg: ProxyConfig,
  password: string,
): Promise<ProxyTestResult> {
  const lines = [
    `CONNECT ${TEST_TARGET_HOST}:${TEST_TARGET_PORT} HTTP/1.1`,
    `Host: ${TEST_TARGET_HOST}:${TEST_TARGET_PORT}`,
    'Proxy-Connection: close',
  ];
  if (cfg.username) {
    const basic = Buffer.from(`${cfg.username}:${password}`, 'utf8').toString('base64');
    lines.push(`Proxy-Authorization: Basic ${basic}`);
  }
  socket.write(lines.join('\r\n') + '\r\n\r\n');

  const head = await reader.readHttpHeaders();
  const statusLine = head.split(/\r?\n/)[0] ?? '';
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(statusLine.trim());
  if (!match) return { ok: false, message: 'Proxy returned an unrecognised response to CONNECT.' };
  const code = Number(match[1]);
  if (code === 200) {
    return { ok: true, message: `Proxy accepted CONNECT to ${TEST_TARGET_HOST}:${TEST_TARGET_PORT}.` };
  }
  if (code === 407) {
    return {
      ok: false,
      message: cfg.username
        ? 'Proxy rejected the supplied credentials (HTTP 407).'
        : 'Proxy requires authentication (HTTP 407); add a username and password.',
    };
  }
  return { ok: false, message: `Proxy refused CONNECT (HTTP ${code}).` };
}

const SOCKS_REPLY_MESSAGES: Record<number, string> = {
  1: 'general SOCKS server failure',
  2: 'connection not allowed by ruleset',
  3: 'network unreachable',
  4: 'host unreachable',
  5: 'connection refused by destination',
  6: 'TTL expired',
  7: 'command not supported',
  8: 'address type not supported',
};

async function testSocks5Proxy(
  reader: BufferedSocket,
  socket: net.Socket,
  cfg: ProxyConfig,
  password: string,
): Promise<ProxyTestResult> {
  const hasCreds = Boolean(cfg.username);
  // Greeting: version 5, methods [no-auth] or [no-auth, user/pass].
  socket.write(hasCreds ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await reader.readExact(2);
  if (greeting[0] !== 0x05) return { ok: false, message: 'Endpoint is not a SOCKS5 proxy (bad greeting).' };
  const method = greeting[1];
  if (method === 0xff) return { ok: false, message: 'SOCKS5 proxy accepted none of the offered authentication methods.' };

  if (method === 0x02) {
    if (!hasCreds) return { ok: false, message: 'SOCKS5 proxy requires username/password authentication.' };
    const user = Buffer.from(cfg.username ?? '', 'utf8');
    const pass = Buffer.from(password, 'utf8');
    if (user.length > 255 || pass.length > 255) {
      return { ok: false, message: 'Proxy username/password is too long for SOCKS5.' };
    }
    socket.write(Buffer.concat([
      Buffer.from([0x01, user.length]), user,
      Buffer.from([pass.length]), pass,
    ]));
    const authReply = await reader.readExact(2);
    if (authReply[1] !== 0x00) return { ok: false, message: 'SOCKS5 proxy rejected the supplied credentials.' };
  } else if (method !== 0x00) {
    return { ok: false, message: `SOCKS5 proxy chose an unsupported authentication method (${method}).` };
  }

  // CONNECT with domain-name address type so DNS resolves at the proxy
  // (no local DNS leak during the test, mirroring Chromium SOCKS5 behaviour).
  const target = Buffer.from(TEST_TARGET_HOST, 'ascii');
  socket.write(Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, target.length]),
    target,
    Buffer.from([(TEST_TARGET_PORT >> 8) & 0xff, TEST_TARGET_PORT & 0xff]),
  ]));

  const head = await reader.readExact(4);
  if (head[0] !== 0x05) return { ok: false, message: 'SOCKS5 proxy returned a malformed CONNECT reply.' };
  const reply = head[1];
  const atyp = head[3];
  // Consume the bound address + port so the reply is fully validated.
  if (atyp === 0x01) await reader.readExact(4 + 2);
  else if (atyp === 0x03) { const len = (await reader.readExact(1))[0]; await reader.readExact(len + 2); }
  else if (atyp === 0x04) await reader.readExact(16 + 2);
  else return { ok: false, message: 'SOCKS5 proxy returned an unknown address type.' };

  if (reply === 0x00) {
    return { ok: true, message: `SOCKS5 proxy connected to ${TEST_TARGET_HOST}:${TEST_TARGET_PORT}.` };
  }
  return {
    ok: false,
    message: `SOCKS5 CONNECT failed: ${SOCKS_REPLY_MESSAGES[reply] ?? `reply code ${reply}`}.`,
  };
}

/**
 * Really test a proxy: TCP (or TLS for https proxies) to host:port, then an
 * HTTP CONNECT or a full SOCKS5 greeting/auth/CONNECT handshake against
 * example.com:443. 6s overall deadline. Never reports success it did not
 * observe, and never includes credentials in the result message.
 */
export async function testProxyConnection(
  cfg: ProxyConfig,
  password?: string,
): Promise<ProxyTestResult> {
  if (!cfg || cfg.type === 'none') {
    return { ok: false, message: 'No proxy is configured for this profile.' };
  }
  const invalid = validateProxy(cfg);
  if (invalid) return { ok: false, message: invalid };

  const host = cfg.host.trim().replace(/^\[|\]$/g, '');
  const pass = password ?? cfg.password ?? '';
  const startedAt = Date.now();
  let socket: net.Socket | null = null;

  const run = async (): Promise<ProxyTestResult> => {
    socket = await connectToProxy(cfg, host, (pending) => { socket = pending; });
    const reader = new BufferedSocket(socket);
    const result = cfg.type === 'socks5'
      ? await testSocks5Proxy(reader, socket, cfg, pass)
      : await testHttpProxy(reader, socket, cfg, pass);
    return { ...result, latencyMs: Date.now() - startedAt };
  };

  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<ProxyTestResult>((resolve) => {
    timer = setTimeout(() => {
      socket?.destroy();
      resolve({ ok: false, message: `Proxy test timed out after ${TEST_TIMEOUT_MS / 1000}s.` });
    }, TEST_TIMEOUT_MS);
  });

  try {
    return await Promise.race([run(), deadline]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown error';
    return { ok: false, message: `Could not reach proxy ${host}:${cfg.port} (${detail}).` };
  } finally {
    if (timer) clearTimeout(timer);
    // Assigned inside run()'s closure, which TS control-flow cannot see.
    (socket as net.Socket | null)?.destroy();
  }
}

/**
 * Apply a profile's proxy to its session.
 * - type 'none' (and not proxyOnly): direct.
 * - Configured proxy: really tested first, then core/proxy's
 *   resolveEffectiveProxy() decides. With proxyOnly on, an unreachable or
 *   invalid proxy points the session at a dead local endpoint (fail-closed)
 *   — it never silently falls back to a direct connection. With proxyOnly
 *   off, an unreachable proxy falls back direct only because the user's own
 *   setting allows that, and the returned message says so.
 */
async function safeSetProxy(
  sess: Session,
  config: Parameters<Session['setProxy']>[0],
  failClosedOnError: boolean,
): Promise<void> {
  try {
    await sess.setProxy(config);
  } catch (err) {
    if (!failClosedOnError) throw err;
    // Never leave a previous direct configuration in place when the user
    // demanded proxy-only: force the dead endpoint, then surface the error.
    try {
      await sess.setProxy({
        proxyRules: 'http=127.0.0.1:9;https=127.0.0.1:9',
        proxyBypassRules: '<-loopback>',
      });
    } catch { /* both attempts failed; original error below is the signal */ }
    throw err;
  }
}

export async function applyProxyToSession(
  sess: Session,
  profile: Profile,
  password?: string,
): Promise<{ ok: boolean; message: string }> {
  const cfg = profile.proxy;

  if (!cfg || cfg.type === 'none') {
    const effective = resolveEffectiveProxy(cfg ?? { type: 'none', host: '', port: 0, proxyOnly: false }, null);
    if (effective.blocked) {
      await safeSetProxy(sess, { proxyRules: effective.rules, proxyBypassRules: '<-loopback>' }, true);
      return { ok: false, message: effective.reason };
    }
    await safeSetProxy(sess, { mode: 'direct' }, !!cfg?.proxyOnly);
    return { ok: true, message: effective.reason };
  }

  const invalid = validateProxy(cfg);
  if (invalid) {
    const effective = resolveEffectiveProxy(cfg, null);
    if (effective.blocked) {
      await safeSetProxy(sess, { proxyRules: effective.rules, proxyBypassRules: '<-loopback>' }, true);
    } else {
      await safeSetProxy(sess, { mode: 'direct' }, false);
    }
    return { ok: false, message: effective.reason };
  }

  const test = await testProxyConnection(cfg, password);
  const effective = resolveEffectiveProxy(cfg, test.ok);

  if (!effective.rules) {
    await safeSetProxy(sess, { mode: 'direct' }, !!cfg.proxyOnly);
  } else {
    // When not blocked, the rules are exactly buildProxyRules(cfg); when
    // blocked they are the fail-closed dead endpoint from core/proxy.
    const rules = effective.blocked ? effective.rules : buildProxyRules(cfg);
    await safeSetProxy(sess, {
      proxyRules: rules,
      // '<-loopback>' removes Chromium's implicit loopback bypass so even
      // localhost cannot leak around the fail-closed endpoint. In
      // proxy-only mode the bypass list is NOT honoured at all: any bypass
      // entry is a direct-connection leak the user explicitly forbade.
      proxyBypassRules:
        effective.blocked || cfg.proxyOnly ? '<-loopback>' : cfg.bypassList || '<local>',
    }, !!cfg.proxyOnly);
  }

  const latency = test.ok && test.latencyMs !== undefined ? ` (${test.latencyMs} ms)` : '';
  return {
    ok: test.ok && !effective.blocked,
    message: `${test.message}${latency} ${effective.reason}`.trim(),
  };
}
