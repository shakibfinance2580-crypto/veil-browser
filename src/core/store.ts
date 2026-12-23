// Pure profile/store helpers. No Electron imports — safe to unit test and to
// reuse from main, renderer, or tooling. Profile isolation itself is enforced
// by Electron session partitions; partitionForProfile() is the single source
// of truth for that naming so no caller can invent its own scheme.

import {
  Bookmark,
  DEFAULT_PRIVACY,
  DEFAULT_PROXY,
  HistoryEntry,
  PrivacyConfig,
  Profile,
  ProxyConfig,
} from '../shared/types';

export const DEFAULT_PROFILE_COLOR = '#6d5df6';
export const DEFAULT_PROFILE_ICON = '●';
export const MAX_PROFILE_NAME_LENGTH = 40;
export const MAX_PROFILE_ICON_LENGTH = 2;
export const DEFAULT_HISTORY_LIMIT = 1000;

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
// UUIDs and other alphanumeric-dash ids. Deliberately excludes path
// separators, dots, whitespace and partition syntax so an id can never
// escape its own partition namespace.
const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}[A-Za-z0-9]$|^[A-Za-z0-9]$/;

export function isValidProfileId(id: unknown): id is string {
  return typeof id === 'string' && PROFILE_ID_RE.test(id);
}

/**
 * Electron session partition for a profile. The `persist:` prefix makes
 * cookies/cache/storage durable on disk; the per-profile suffix is what
 * isolates one profile's site data from every other's.
 * Throws on an invalid id rather than silently producing a shared or
 * attacker-controlled partition name.
 */
export function partitionForProfile(profileId: string): string {
  if (!isValidProfileId(profileId)) {
    throw new Error(`Invalid profile id: ${JSON.stringify(profileId)}`);
  }
  return `persist:veil-${profileId}`;
}

function clonePrivacy(privacy: PrivacyConfig): PrivacyConfig {
  return { ...privacy, permissions: { ...privacy.permissions } };
}

function cloneProxy(proxy: ProxyConfig): ProxyConfig {
  return { ...proxy };
}

function cleanName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const trimmed = Array.from(name.trim()).slice(0, MAX_PROFILE_NAME_LENGTH).join('').trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanIcon(icon: unknown): string | undefined {
  if (typeof icon !== 'string') return undefined;
  // Slice by code point so surrogate-pair emoji are not cut in half.
  const glyphs = Array.from(icon.trim()).slice(0, MAX_PROFILE_ICON_LENGTH);
  const cleaned = glyphs.join('').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function cleanColor(color: unknown): string | undefined {
  if (typeof color !== 'string') return undefined;
  const trimmed = color.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/** Build a new profile record with deep-copied default privacy/proxy config. */
export function createProfileRecord(
  name: string,
  icon: string,
  color: string,
  id: string,
  now: number,
): Profile {
  if (!isValidProfileId(id)) {
    throw new Error(`Invalid profile id: ${JSON.stringify(id)}`);
  }
  return {
    id,
    name: cleanName(name) ?? 'Profile',
    icon: cleanIcon(icon) ?? DEFAULT_PROFILE_ICON,
    color: cleanColor(color) ?? DEFAULT_PROFILE_COLOR,
    createdAt: now,
    privacy: clonePrivacy(DEFAULT_PRIVACY),
    proxy: cloneProxy(DEFAULT_PROXY),
  };
}

/**
 * Whitelist-sanitize a renderer-supplied profile patch. Identity fields
 * (id, createdAt) and unknown keys are stripped; invalid values are dropped
 * rather than persisted. Nested privacy/proxy objects are copied so callers
 * cannot mutate stored state through a retained reference.
 */
export function sanitizeProfilePatch(patch: Partial<Profile>): Partial<Profile> {
  const out: Partial<Profile> = {};
  if (!patch || typeof patch !== 'object') return out;

  const name = cleanName(patch.name);
  if (name !== undefined) out.name = name;

  const icon = cleanIcon(patch.icon);
  if (icon !== undefined) out.icon = icon;

  const color = cleanColor(patch.color);
  if (color !== undefined) out.color = color;

  if (patch.privacy && typeof patch.privacy === 'object') {
    const src = patch.privacy as unknown as Record<string, unknown>;
    const bool = (key: string, fallback: boolean) =>
      typeof src[key] === 'boolean' ? (src[key] as boolean) : fallback;
    const permissions: Record<string, 'allow' | 'deny' | 'ask'> = { ...DEFAULT_PRIVACY.permissions };
    if (src.permissions && typeof src.permissions === 'object') {
      for (const [k, v] of Object.entries(src.permissions as Record<string, unknown>)) {
        if (v === 'allow' || v === 'deny' || v === 'ask') permissions[k] = v;
      }
    }
    out.privacy = {
      canvasProtection: bool('canvasProtection', DEFAULT_PRIVACY.canvasProtection),
      webglProtection: bool('webglProtection', DEFAULT_PRIVACY.webglProtection),
      webrtcProtection: bool('webrtcProtection', DEFAULT_PRIVACY.webrtcProtection),
      blockThirdPartyCookies: bool('blockThirdPartyCookies', DEFAULT_PRIVACY.blockThirdPartyCookies),
      trackingProtection: bool('trackingProtection', DEFAULT_PRIVACY.trackingProtection),
      doNotTrack: bool('doNotTrack', DEFAULT_PRIVACY.doNotTrack),
      javascriptEnabled: bool('javascriptEnabled', DEFAULT_PRIVACY.javascriptEnabled),
      httpsOnly: bool('httpsOnly', DEFAULT_PRIVACY.httpsOnly),
      secureDns:
        src.secureDns === 'off' || src.secureDns === 'secure' || src.secureDns === 'automatic'
          ? src.secureDns
          : DEFAULT_PRIVACY.secureDns,
      secureDnsServer:
        typeof src.secureDnsServer === 'string' && src.secureDnsServer.length <= 512
          ? src.secureDnsServer
          : undefined,
      userAgent:
        typeof src.userAgent === 'string' ? src.userAgent.slice(0, 512) : DEFAULT_PRIVACY.userAgent,
      permissions,
    };
  }

  if (patch.proxy && typeof patch.proxy === 'object') {
    const src = patch.proxy as unknown as Record<string, unknown>;
    // Whitelist only. In particular passwordEnc/hasPassword from a renderer
    // patch must never be persisted: ciphertext is produced solely by
    // ProfileStore from a plaintext password via safeStorage.
    const proxy: ProxyConfig = {
      type:
        src.type === 'http' || src.type === 'https' || src.type === 'socks5' ? src.type : 'none',
      host: typeof src.host === 'string' ? src.host.slice(0, 253) : '',
      port:
        typeof src.port === 'number' && Number.isInteger(src.port) && src.port >= 0 && src.port <= 65535
          ? src.port
          : 0,
      proxyOnly: src.proxyOnly === true,
    };
    if (typeof src.username === 'string') proxy.username = src.username.slice(0, 255);
    if (typeof src.password === 'string') proxy.password = src.password;
    if (typeof src.bypassList === 'string') proxy.bypassList = src.bypassList.slice(0, 1024);
    out.proxy = proxy;
  }

  if (typeof patch.downloadDir === 'string') {
    const dir = patch.downloadDir.trim();
    out.downloadDir = dir.length > 0 ? dir : undefined;
  }

  return out;
}

/**
 * Keep only the newest `maxPerProfile` history entries for each profile.
 * Returns a new array sorted newest-first; the input is not mutated.
 */
export function pruneHistory(
  entries: HistoryEntry[],
  maxPerProfile: number = DEFAULT_HISTORY_LIMIT,
): HistoryEntry[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const limit = Math.floor(maxPerProfile);
  if (!Number.isFinite(limit) || limit <= 0) return [];

  const byProfile = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    if (!entry || typeof entry.profileId !== 'string' || !Number.isFinite(entry.visitedAt)) continue;
    const list = byProfile.get(entry.profileId);
    if (list) list.push(entry);
    else byProfile.set(entry.profileId, [entry]);
  }

  const kept: HistoryEntry[] = [];
  for (const list of byProfile.values()) {
    // Copy before sorting so the caller's array order is untouched.
    kept.push(...[...list].sort((a, b) => b.visitedAt - a.visitedAt).slice(0, limit));
  }
  return kept.sort((a, b) => b.visitedAt - a.visitedAt);
}

/**
 * Remove duplicate bookmarks (same profile + same URL), keeping the earliest
 * created. The same URL bookmarked in different profiles is NOT a duplicate —
 * profiles are isolated. Output order follows first appearance of each key.
 */
export function dedupeBookmarks(bookmarks: Bookmark[]): Bookmark[] {
  if (!Array.isArray(bookmarks)) return [];
  const best = new Map<string, Bookmark>();
  const order: string[] = [];
  for (const bookmark of bookmarks) {
    if (!bookmark || typeof bookmark.profileId !== 'string' || typeof bookmark.url !== 'string') continue;
    const key = `${bookmark.profileId}\u0000${bookmark.url}`;
    const existing = best.get(key);
    if (!existing) {
      best.set(key, bookmark);
      order.push(key);
    } else if (bookmark.createdAt < existing.createdAt) {
      best.set(key, bookmark);
    }
  }
  return order.map((key) => best.get(key) as Bookmark);
}
