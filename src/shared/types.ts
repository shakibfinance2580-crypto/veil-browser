// Shared contract between main, preload, renderer, and core modules.
// All agents MUST code against these types exactly. Do not change without updating docs/CONTRACT.md.

export type ProxyType = 'none' | 'http' | 'https' | 'socks5';

export interface ProxyConfig {
  type: ProxyType;
  host: string;
  port: number;
  username?: string;
  /** Plaintext only in transit renderer->main; main encrypts with safeStorage before persisting. Never returned to renderer. */
  password?: string;
  hasPassword?: boolean;
  /** Fail-closed: if proxy is unreachable, block all navigation instead of falling back to direct. */
  proxyOnly: boolean;
  bypassList?: string;
}

export interface PrivacyConfig {
  canvasProtection: boolean;
  webglProtection: boolean;
  webrtcProtection: boolean; // restrict to proxied / non-host candidates
  blockThirdPartyCookies: boolean;
  trackingProtection: boolean;
  doNotTrack: boolean;
  javascriptEnabled: boolean;
  httpsOnly: boolean;
  secureDns: 'off' | 'automatic' | 'secure';
  secureDnsServer?: string; // DoH template URL when secureDns === 'secure'
  userAgent: string; // '' = default Chromium UA
  permissions: Record<string, 'allow' | 'deny' | 'ask'>; // media, geolocation, notifications, midi, pointerLock, fullscreen, openExternal
}

export interface FingerprintConfig {
  seed: string; // stable per profile, drives noise
  userAgent: string; // '' = default
  platform: string; // navigator.platform e.g. Win32 / MacIntel / Linux x86_64
  language: string; // e.g. en-US
  languages: string[]; // navigator.languages
  timezone: string; // IANA e.g. Asia/Dhaka (Intl spoof via injection)
  screenWidth: number;
  screenHeight: number;
  hardwareConcurrency: number; // navigator.hardwareConcurrency
  deviceMemory: number; // navigator.deviceMemory (GB)
  maxTouchPoints: number;
  canvasNoise: boolean;
  webglVendor: string; // '' = real
  webglRenderer: string; // '' = real
  audioNoise: boolean;
}

export interface Profile {
  id: string;
  name: string;
  icon: string; // emoji or single glyph chosen by user
  color: string;
  createdAt: number;
  privacy: PrivacyConfig;
  proxy: ProxyConfig;
  downloadDir?: string;
  // v0.3 AdsPower-style fields (optional for backward compat with old data)
  group?: string;
  tags?: string[];
  notes?: string;
  fingerprint?: FingerprintConfig;
  lastOpenedAt?: number;
  startupUrl?: string;
}

export interface ApiServerStatus {
  enabled: boolean;
  port: number;
  token: string;
}

export interface TabState {
  id: string;
  profileId: string;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  active: boolean;
}

export interface HistoryEntry { id: string; profileId: string; url: string; title: string; visitedAt: number; }
export interface Bookmark { id: string; profileId: string; url: string; title: string; createdAt: number; }

export interface DownloadState {
  id: string;
  profileId: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';
  startedAt: number;
}

export interface Entitlement {
  tier: 'free' | 'premium';
  maxProfiles: number; // 2 free, 10 premium
  email?: string;
  expiresAt?: number;
  valid: boolean;
  reason?: string;
}

export interface AppState {
  profiles: Profile[];
  activeProfileId: string;
  tabs: TabState[];
  activeTabId: string | null;
  history: HistoryEntry[];
  bookmarks: Bookmark[];
  downloads: DownloadState[];
  entitlement: Entitlement;
  theme: 'dark' | 'light';
  engine: 'chromium';
  versions: { app: string; electron: string; chrome: string; node: string };
  proxyStatus: Record<string, { ok: boolean | null; message: string; checkedAt?: number }>;
  blockedTrackers: Record<string, number>; // profileId -> count this session
  apiServer: ApiServerStatus;
  /** Set by main's GitHub release check when a newer version is published. */
  updateAvailable?: { version: string; url: string } | null;
}

/** IPC surface exposed by preload as window.veil. Renderer agents code against this. */
export interface VeilApi {
  getState(): Promise<AppState>;
  onState(cb: (s: AppState) => void): () => void;
  navigate(tabId: string, input: string): Promise<void>;
  newTab(profileId?: string, url?: string): Promise<void>;
  closeTab(tabId: string): Promise<void>;
  selectTab(tabId: string): Promise<void>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  stop(tabId: string): Promise<void>;
  createProfile(name: string, icon: string, color: string): Promise<{ ok: boolean; error?: string }>;
  updateProfile(id: string, patch: Partial<Profile>): Promise<{ ok: boolean; error?: string }>;
  deleteProfile(id: string): Promise<{ ok: boolean; error?: string }>;
  selectProfile(id: string): Promise<void>;
  setPrivacy(profileId: string, privacy: PrivacyConfig): Promise<void>;
  setProxy(profileId: string, proxy: ProxyConfig): Promise<{ ok: boolean; message: string }>;
  testProxy(profileId: string): Promise<{ ok: boolean; message: string }>;
  addBookmark(tabId: string): Promise<void>;
  removeBookmark(id: string): Promise<void>;
  clearHistory(profileId: string): Promise<void>;
  clearSiteData(profileId: string): Promise<void>;
  downloadAction(id: string, action: 'pause' | 'resume' | 'cancel' | 'open' | 'showInFolder'): Promise<void>;
  setTheme(theme: 'dark' | 'light'): Promise<void>;
  activateLicense(licenseKey: string): Promise<Entitlement>;
  openExternal(url: string): Promise<void>;
  setChromeHeight(px: number): Promise<void>; // renderer reports toolbar height so main can position WebContentsView
  newWindow(): Promise<void>;
  // v0.3 AdsPower-style
  batchCreateProfiles(count: number, prefix: string, group?: string): Promise<{ ok: boolean; created?: number; error?: string }>;
  duplicateProfile(id: string): Promise<{ ok: boolean; id?: string; error?: string }>;
  exportCookies(profileId: string): Promise<{ ok: boolean; json?: string; error?: string }>;
  importCookies(profileId: string, json: string): Promise<{ ok: boolean; imported?: number; error?: string }>;
  setApiServer(enabled: boolean): Promise<ApiServerStatus>;
  regenerateFingerprint(profileId: string): Promise<void>;
}

declare global { interface Window { veil: VeilApi; } }

export const DEFAULT_PRIVACY: PrivacyConfig = {
  canvasProtection: true, webglProtection: true, webrtcProtection: true,
  blockThirdPartyCookies: true, trackingProtection: true, doNotTrack: true,
  javascriptEnabled: true, httpsOnly: false, secureDns: 'automatic',
  userAgent: '', permissions: { media: 'ask', geolocation: 'ask', notifications: 'ask' },
};
export const DEFAULT_PROXY: ProxyConfig = { type: 'none', host: '', port: 0, proxyOnly: false, bypassList: '<local>' };

/** Neutral default fingerprint for migrated/new profiles; seed is stable per profile. */
export function defaultFingerprintConfig(seed: string): FingerprintConfig {
  return {
    seed: seed || 'veil',
    userAgent: '',
    platform: 'Win32',
    language: 'en-US',
    languages: ['en-US', 'en'],
    timezone: 'Asia/Dhaka',
    screenWidth: 1920,
    screenHeight: 1080,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    maxTouchPoints: 0,
    canvasNoise: true,
    webglVendor: '',
    webglRenderer: '',
    audioNoise: true,
  };
}
