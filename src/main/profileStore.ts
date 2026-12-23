// Persistent app data for Veil Browser: profiles, per-profile history,
// bookmarks and download metadata, theme, and the premium license token.
//
// Stored as a single JSON file (veil-data.json) in Electron's userData dir.
// Profile *site data* isolation (cookies/cache/storage) is handled by
// Electron session partitions (see partitionForProfile in core/store); this
// store only holds app-level records, each tagged with its profileId.
//
// Proxy passwords: plaintext exists only transiently in memory (renderer ->
// main). On save() each password is encrypted with Electron safeStorage
// (OS keychain / DPAPI on Windows) and stored base64 as proxy.passwordEnc;
// the plaintext field is deleted before anything touches disk. If OS
// encryption is unavailable the password is dropped entirely — it is never
// written in plaintext — and hasPassword is set false so the UI can say so.

import { randomBytes, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { safeStorage } from 'electron';

import {
  cleanGroup,
  cleanNotes,
  cleanStartupUrl,
  cleanTags,
  createProfileRecord,
  isValidProfileId,
  pruneHistory,
  sanitizeFingerprint,
} from '../core/store';
import {
  Bookmark,
  DEFAULT_PRIVACY,
  DownloadState,
  HistoryEntry,
  Profile,
  ProxyConfig,
} from '../shared/types';

/** Proxy config as persisted: passwordEnc replaces the plaintext password. */
export type StoredProxyConfig = ProxyConfig & { passwordEnc?: string };
export type StoredProfile = Profile & { proxy: StoredProxyConfig };

export interface StoredData {
  profiles: StoredProfile[];
  activeProfileId: string;
  history: HistoryEntry[];
  bookmarks: Bookmark[];
  /** Download metadata only; live DownloadItems are owned by DownloadManager. */
  downloads: DownloadState[];
  theme: 'dark' | 'light';
  licenseToken?: string;
  /** v0.3 local automation API settings (token never leaves this machine). */
  apiToken?: string;
  apiEnabled?: boolean;
}

const DATA_FILE = 'veil-data.json';

function encryptionAvailable(): boolean {
  try {
    return !!safeStorage && safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

const API_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function generateApiToken(): string {
  return randomBytes(24).toString('hex');
}

function defaultData(): StoredData {
  const profile = createProfileRecord('Personal', '●', '#6d5df6', randomUUID(), Date.now());
  return {
    profiles: [profile],
    activeProfileId: profile.id,
    history: [],
    bookmarks: [],
    downloads: [],
    theme: 'dark',
    apiToken: generateApiToken(),
    apiEnabled: false,
  };
}

/** Merge a persisted profile over defaults so missing/new fields are safe. */
function normalizeProfile(raw: unknown): StoredProfile | null {
  if (!isRecord(raw) || !isValidProfileId(raw.id)) return null;
  const base = createProfileRecord(
    typeof raw.name === 'string' ? raw.name : 'Profile',
    typeof raw.icon === 'string' ? raw.icon : '●',
    typeof raw.color === 'string' ? raw.color : '#6d5df6',
    raw.id,
    typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
  );
  const privacy = isRecord(raw.privacy) ? raw.privacy : {};
  const proxy = isRecord(raw.proxy) ? raw.proxy : {};
  const storedProxy: StoredProxyConfig = {
    type:
      proxy.type === 'http' || proxy.type === 'https' || proxy.type === 'socks5'
        ? proxy.type
        : 'none',
    host: typeof proxy.host === 'string' ? proxy.host.slice(0, 253) : '',
    port:
      typeof proxy.port === 'number' && Number.isInteger(proxy.port) &&
      proxy.port >= 0 && proxy.port <= 65535
        ? proxy.port
        : 0,
    proxyOnly: proxy.proxyOnly === true,
  };
  if (typeof proxy.username === 'string') storedProxy.username = proxy.username.slice(0, 255);
  if (typeof proxy.bypassList === 'string') storedProxy.bypassList = proxy.bypassList.slice(0, 1024);
  if (typeof proxy.passwordEnc === 'string' && proxy.passwordEnc.length > 0) {
    storedProxy.passwordEnc = proxy.passwordEnc;
  } else {
    delete storedProxy.passwordEnc;
  }
  // A plaintext password should never be on disk. If one is found (tampered
  // or legacy file), keep it only in memory; load() immediately re-saves,
  // which encrypts or drops it. hasPassword reflects what we can actually use.
  if (typeof proxy.password !== 'string' || proxy.password.length === 0) {
    delete storedProxy.password;
  }
  storedProxy.hasPassword = !!storedProxy.passwordEnc || !!storedProxy.password;

  const profile: StoredProfile = {
    ...base,
    privacy: {
      canvasProtection: typeof privacy.canvasProtection === 'boolean' ? privacy.canvasProtection : DEFAULT_PRIVACY.canvasProtection,
      webglProtection: typeof privacy.webglProtection === 'boolean' ? privacy.webglProtection : DEFAULT_PRIVACY.webglProtection,
      webrtcProtection: typeof privacy.webrtcProtection === 'boolean' ? privacy.webrtcProtection : DEFAULT_PRIVACY.webrtcProtection,
      blockThirdPartyCookies: typeof privacy.blockThirdPartyCookies === 'boolean' ? privacy.blockThirdPartyCookies : DEFAULT_PRIVACY.blockThirdPartyCookies,
      trackingProtection: typeof privacy.trackingProtection === 'boolean' ? privacy.trackingProtection : DEFAULT_PRIVACY.trackingProtection,
      doNotTrack: typeof privacy.doNotTrack === 'boolean' ? privacy.doNotTrack : DEFAULT_PRIVACY.doNotTrack,
      javascriptEnabled: typeof privacy.javascriptEnabled === 'boolean' ? privacy.javascriptEnabled : DEFAULT_PRIVACY.javascriptEnabled,
      httpsOnly: typeof privacy.httpsOnly === 'boolean' ? privacy.httpsOnly : DEFAULT_PRIVACY.httpsOnly,
      secureDns:
        privacy.secureDns === 'off' || privacy.secureDns === 'secure' || privacy.secureDns === 'automatic'
          ? privacy.secureDns
          : DEFAULT_PRIVACY.secureDns,
      secureDnsServer:
        typeof privacy.secureDnsServer === 'string' && privacy.secureDnsServer.length <= 512
          ? privacy.secureDnsServer
          : undefined,
      userAgent: typeof privacy.userAgent === 'string' ? privacy.userAgent.slice(0, 512) : '',
      permissions: {
        ...DEFAULT_PRIVACY.permissions,
        ...(isRecord(privacy.permissions)
          ? (Object.fromEntries(
              Object.entries(privacy.permissions).filter(
                ([, v]) => v === 'allow' || v === 'deny' || v === 'ask',
              ),
            ) as Record<string, 'allow' | 'deny' | 'ask'>)
          : {}),
      },
    },
    proxy: storedProxy,
  };
  if (typeof raw.downloadDir === 'string' && raw.downloadDir.trim()) {
    profile.downloadDir = raw.downloadDir;
  }
  // v0.3 migration: old profiles get group/tags/notes/fingerprint defaults
  // (fingerprint seed = profile id, stable across restarts).
  profile.group = cleanGroup(raw.group) ?? 'Default';
  profile.tags = cleanTags(raw.tags) ?? [];
  profile.notes = cleanNotes(raw.notes) ?? '';
  profile.fingerprint = sanitizeFingerprint(raw.fingerprint, raw.id as string);
  profile.startupUrl = cleanStartupUrl(raw.startupUrl);
  if (
    typeof raw.lastOpenedAt === 'number' &&
    Number.isFinite(raw.lastOpenedAt) &&
    raw.lastOpenedAt >= 0
  ) {
    profile.lastOpenedAt = Math.floor(raw.lastOpenedAt);
  }
  return profile;
}

function normalizeEntries<T extends { id: string; profileId: string }>(
  raw: unknown,
  valid?: (e: Record<string, unknown>) => boolean,
): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (e): e is T =>
      isRecord(e) &&
      typeof e.id === 'string' &&
      typeof e.profileId === 'string' &&
      (valid ? valid(e) : true),
  );
}

const MAX_DATA_FILE_BYTES = 32 * 1024 * 1024;

export class ProfileStore {
  readonly filePath: string;
  private _data: StoredData;

  constructor(private readonly userDataDir: string) {
    this.filePath = path.join(userDataDir, DATA_FILE);
    this._data = defaultData();
  }

  /** Live data object. Mutate it, then call save(). Treat passwords as transient. */
  get data(): StoredData {
    return this._data;
  }

  get profiles(): StoredProfile[] {
    return this._data.profiles;
  }

  get activeProfileId(): string {
    return this._data.activeProfileId;
  }

  getProfile(profileId: string): StoredProfile | undefined {
    return this._data.profiles.find((p) => p.id === profileId);
  }

  /** Local automation API token, generated+persisted on first use. */
  get apiToken(): string {
    if (!this._data.apiToken || !API_TOKEN_RE.test(this._data.apiToken)) {
      this._data.apiToken = generateApiToken();
      this.save();
    }
    return this._data.apiToken;
  }

  get apiEnabled(): boolean {
    return this._data.apiEnabled === true;
  }

  setApiEnabled(enabled: boolean): void {
    this._data.apiEnabled = enabled;
    // Ensure a token exists before the server can be started.
    if (!this._data.apiToken || !API_TOKEN_RE.test(this._data.apiToken)) {
      this._data.apiToken = generateApiToken();
    }
    this.save();
  }

  regenerateApiToken(): string {
    this._data.apiToken = generateApiToken();
    this.save();
    return this._data.apiToken;
  }

  /**
   * Load from disk. Missing file -> fresh data with a default 'Personal'
   * profile (persisted immediately). Corrupt/unusable file -> the original
   * is preserved as veil-data.json.corrupt-<timestamp> and fresh data is
   * created; we never silently destroy the user's file.
   */
  load(): StoredData {
    fs.mkdirSync(this.userDataDir, { recursive: true });

    if (!fs.existsSync(this.filePath)) {
      this._data = defaultData();
      this.save();
      return this._data;
    }

    let parsed: unknown;
    try {
      if (fs.statSync(this.filePath).size > MAX_DATA_FILE_BYTES) {
        throw new Error('data file too large');
      }
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      this.backupCorruptFile();
      this._data = defaultData();
      this.save();
      return this._data;
    }

    if (!isRecord(parsed) || !Array.isArray(parsed.profiles)) {
      this.backupCorruptFile();
      this._data = defaultData();
      this.save();
      return this._data;
    }

    const seenIds = new Set<string>();
    const profiles = parsed.profiles
      .map(normalizeProfile)
      .filter((p): p is StoredProfile => {
        if (p === null || seenIds.has(p.id)) return false;
        seenIds.add(p.id);
        return true;
      });
    if (profiles.length === 0) {
      this.backupCorruptFile();
      this._data = defaultData();
      this.save();
      return this._data;
    }

    const activeProfileId =
      typeof parsed.activeProfileId === 'string' &&
      profiles.some((p) => p.id === parsed.activeProfileId)
        ? parsed.activeProfileId
        : profiles[0].id;

    // Live download handles do not survive a restart, so anything that was
    // mid-flight is honestly reported as interrupted, not "progressing".
    const downloads = normalizeEntries<DownloadState>(
      parsed.downloads,
      (e) =>
        typeof e.filename === 'string' &&
        typeof e.url === 'string' &&
        typeof e.savePath === 'string' &&
        typeof e.startedAt === 'number',
    )
      .filter((d) => seenIds.has(d.profileId))
      .slice(-500)
      .map((d) =>
      d.state === 'progressing' || d.state === 'paused'
        ? { ...d, state: 'interrupted' as const }
        : d,
    );

    this._data = {
      profiles,
      activeProfileId,
      history: pruneHistory(
        normalizeEntries<HistoryEntry>(
          parsed.history,
          (e) => typeof e.url === 'string' && typeof e.visitedAt === 'number',
        ).filter((h) => seenIds.has(h.profileId)),
      ),
      bookmarks: normalizeEntries<Bookmark>(
        parsed.bookmarks,
        (e) => typeof e.url === 'string',
      )
        .filter((b) => seenIds.has(b.profileId))
        .slice(-5000),
      downloads,
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      licenseToken:
        typeof parsed.licenseToken === 'string' &&
        parsed.licenseToken &&
        parsed.licenseToken.length <= 4096
          ? parsed.licenseToken
          : undefined,
      apiToken:
        typeof parsed.apiToken === 'string' && API_TOKEN_RE.test(parsed.apiToken)
          ? parsed.apiToken
          : generateApiToken(),
      apiEnabled: parsed.apiEnabled === true,
    };

    // Persist migration (new profile fields / API token) and scrub any
    // plaintext password found on disk right away (encrypt or drop).
    const migrated =
      typeof parsed.apiToken !== 'string' ||
      !API_TOKEN_RE.test(parsed.apiToken) ||
      (parsed.profiles as unknown[]).some(
        (p) => isRecord(p) && (!isRecord(p.fingerprint) || typeof p.group !== 'string' || !Array.isArray(p.tags)),
      );
    if (migrated || profiles.some((p) => p.proxy.password)) this.save();
    return this._data;
  }

  /**
   * Persist atomically: write a temp file in the same directory, fsync,
   * then rename over the target so a crash mid-write cannot truncate data.
   * Proxy passwords are encrypted (or dropped) before serialization and the
   * plaintext is removed from the in-memory objects too.
   */
  save(): void {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    for (const profile of this._data.profiles) this.secureProxyPassword(profile);

    // Defense in depth: serialize a copy with every plaintext password and
    // undefined field stripped, regardless of in-memory state.
    const serialized = JSON.stringify(this._data, (key, value) =>
      key === 'password' ? undefined : value,
    );

    const tmpPath = `${this.filePath}.tmp-${process.pid}`;
    try {
      const fd = fs.openSync(tmpPath, 'w', 0o600);
      try {
        fs.writeFileSync(fd, serialized, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* nothing to clean */ }
      throw err;
    }
    // Make the rename itself durable (best-effort; unsupported on Windows).
    try {
      const dirFd = fs.openSync(this.userDataDir, 'r');
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* durability is best-effort here */ }
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // chmod is best-effort (e.g. some Windows filesystems); not fatal.
    }
  }

  /**
   * Profiles safe to send to the renderer: deep-copied, with both the
   * plaintext password and its ciphertext removed. hasPassword tells the UI
   * whether a credential is stored, without exposing it.
   */
  publicProfiles(): Profile[] {
    return this._data.profiles.map((profile) => {
      const copy = JSON.parse(JSON.stringify(profile)) as StoredProfile;
      copy.proxy.hasPassword = !!profile.proxy.passwordEnc || !!profile.proxy.password;
      delete copy.proxy.password;
      delete copy.proxy.passwordEnc;
      return copy;
    });
  }

  /** Decrypted proxy password for a profile, or undefined if none stored. */
  getProxyPassword(profileId: string): string | undefined {
    const profile = this.getProfile(profileId);
    if (!profile) return undefined;
    if (profile.proxy.password) return profile.proxy.password; // not yet saved
    if (!profile.proxy.passwordEnc || !encryptionAvailable()) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(profile.proxy.passwordEnc, 'base64'));
    } catch {
      // Ciphertext from another machine/user keychain: unusable, not an error
      // worth crashing over. Never log the value or the ciphertext.
      return undefined;
    }
  }

  /**
   * Remove a profile's app-level records (history, bookmarks, download
   * metadata). Clearing the Electron session partition (cookies/cache) and
   * removing the profile record itself are the caller's job.
   */
  deleteProfileData(profileId: string): void {
    this._data.history = this._data.history.filter((h) => h.profileId !== profileId);
    this._data.bookmarks = this._data.bookmarks.filter((b) => b.profileId !== profileId);
    this._data.downloads = this._data.downloads.filter((d) => d.profileId !== profileId);
  }

  private secureProxyPassword(profile: StoredProfile): void {
    const proxy = profile.proxy;
    if (proxy.password === undefined) {
      // Unchanged: keep existing ciphertext as-is.
      proxy.hasPassword = !!proxy.passwordEnc;
      return;
    }
    if (proxy.password === '') {
      // Explicit clear from the UI.
      delete proxy.passwordEnc;
      proxy.hasPassword = false;
    } else if (encryptionAvailable()) {
      try {
        proxy.passwordEnc = safeStorage.encryptString(proxy.password).toString('base64');
        proxy.hasPassword = true;
      } catch {
        delete proxy.passwordEnc;
        proxy.hasPassword = false;
      }
    } else {
      // No OS encryption available: never persist plaintext.
      delete proxy.passwordEnc;
      proxy.hasPassword = false;
    }
    delete proxy.password;
  }

  private backupCorruptFile(): void {
    try {
      const backup = `${this.filePath}.corrupt-${Date.now()}-${process.pid}`;
      fs.renameSync(this.filePath, backup);
      console.error(`Veil: data file was corrupt; backed up to ${path.basename(backup)}`);
    } catch {
      console.error('Veil: data file was corrupt and could not be backed up');
    }
  }
}
