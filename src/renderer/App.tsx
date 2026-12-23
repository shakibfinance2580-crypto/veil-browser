import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState, Profile, TabState } from '../shared/types';
import {
  ProfilesPanel, PrivacyPanel, ProxyPanel, DownloadsPanel, HistoryPanel,
  BookmarksPanel, SettingsPanel, DiagnosticsPanel, PremiumPanel, AboutPanel,
} from './components';
import './styles.css';

type PanelName = 'profiles' | 'privacy' | 'proxy' | 'downloads' | 'history'
  | 'bookmarks' | 'settings' | 'diagnostics' | 'premium' | 'about';

const PANELS: { id: PanelName; label: string; icon: string }[] = [
  { id: 'profiles', label: 'Profiles', icon: '◉' },
  { id: 'privacy', label: 'Privacy', icon: '⛨' },
  { id: 'proxy', label: 'Proxy', icon: '⇄' },
  { id: 'downloads', label: 'Downloads', icon: '↓' },
  { id: 'history', label: 'History', icon: '↺' },
  { id: 'bookmarks', label: 'Bookmarks', icon: '★' },
  { id: 'settings', label: 'Settings', icon: '⚙' },
  { id: 'diagnostics', label: 'Diagnostics', icon: '♥' },
  { id: 'premium', label: 'Premium', icon: '◆' },
  { id: 'about', label: 'About', icon: 'ⓘ' },
];

const PANEL_COMPONENTS: Record<PanelName, React.ComponentType<{ state: AppState }>> = {
  profiles: ProfilesPanel, privacy: PrivacyPanel, proxy: ProxyPanel,
  downloads: DownloadsPanel, history: HistoryPanel, bookmarks: BookmarksPanel,
  settings: SettingsPanel, diagnostics: DiagnosticsPanel,
  premium: PremiumPanel, about: AboutPanel,
};

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}


class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error): { error: Error } { return { error }; }
  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[veil] UI render error (recovered by ErrorBoundary):', error, info.componentStack);
  }
  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="app error-boundary" role="alert"
        style={{ display: 'flex', flexDirection: 'column', height: '100vh', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32, textAlign: 'center' }}>
        <div className="welcome-logo" aria-hidden>V</div>
        <h1 className="error-boundary-title" style={{ margin: 0 }}>Veil hit a UI error</h1>
        <p className="error-boundary-message" style={{ maxWidth: 560, opacity: 0.85 }}>
          The interface crashed, but your profiles, logins, bookmarks and settings are
          stored separately and are <strong>not</strong> deleted. Reloading the UI is safe.
        </p>
        <code className="error-boundary-detail"
          style={{ maxWidth: 640, overflowWrap: 'anywhere', fontSize: 12, opacity: 0.7 }}>
          {this.state.error.message}
        </code>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload UI</button>
          <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      </div>
    );
  }
}

/** Favicon with graceful fallback when the icon URL is dead/blocked. */
function TabFavicon({ src }: { src: string }): React.JSX.Element {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  if (broken) {
    return <span className="tab-favicon-fallback" style={{ flex: '0 0 auto', width: 16, textAlign: 'center' }}>◎</span>;
  }
  return <img className="tab-favicon" src={src} alt="" width={16} height={16}
    style={{ flex: '0 0 auto' }} onError={() => setBroken(true)} />;
}

const ONBOARDING_STEPS = [
  {
    icon: '◉', title: 'Profiles that are truly separate',
    body: 'Each profile has its own logins, cookies, history and cache — isolated at the storage level. ' +
      'Work, personal and shopping never mix. Free includes 2 profiles, Premium up to 10.',
  },
  {
    icon: '⛨', title: 'Privacy Center, always on',
    body: 'Tracker blocking, third-party cookie blocking, canvas/WebGL fingerprint protection, ' +
      'WebRTC leak protection and Do Not Track are on by default — per profile, and adjustable any time.',
  },
  {
    icon: '⇄', title: 'Proxy with fail-closed safety',
    body: 'Give any profile its own HTTP, HTTPS or SOCKS5 proxy. With proxy-only mode on, ' +
      'if the proxy dies Veil blocks traffic instead of silently leaking your real connection.',
  },
];

function onboardingDone(): boolean {
  try { return window.localStorage.getItem('veil-onboarded') === '1'; } catch { return true; }
}

function Shell(): React.JSX.Element {
  const [state, setState] = useState<AppState | null>(null);
  const [bridgeMissing, setBridgeMissing] = useState(false);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [address, setAddress] = useState('');
  const [addressFocused, setAddressFocused] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [welcomeInput, setWelcomeInput] = useState('');
  const [toast, setToast] = useState<{ id: number; message: string; kind: 'info' | 'error' } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => !onboardingDone());
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((message: string, kind: 'info' | 'error' = 'info') => {
    window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'error' ? 7000 : 3500);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  // Global error recovery: log + toast instead of a dead UI.
  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      console.error('[veil] window error:', e.error ?? e.message);
      showToast(`Something went wrong: ${e.message || 'unexpected error'}`, 'error');
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      console.error('[veil] unhandled rejection:', e.reason);
      const msg = e.reason instanceof Error ? e.reason.message : String(e.reason ?? 'unknown error');
      showToast(`Action failed: ${msg}`, 'error');
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, [showToast]);

  const finishOnboarding = useCallback(() => {
    try { window.localStorage.setItem('veil-onboarded', '1'); } catch { /* UI pref only */ }
    setOnboardingOpen(false);
    setOnboardingStep(0);
  }, []);
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<PanelName | null>(null);
  panelRef.current = panel;
  const overlayRef = useRef(false);

  // --- State subscription -------------------------------------------------
  useEffect(() => {
    if (typeof window === 'undefined' || !window.veil) {
      setBridgeMissing(true);
      return;
    }
    let alive = true;
    window.veil.getState().then((s) => { if (alive) setState(s); }).catch(() => setBridgeMissing(true));
    const off = window.veil.onState((s) => setState(s));
    return () => { alive = false; if (typeof off === 'function') off(); };
  }, []);

  // --- Theme --------------------------------------------------------------
  useEffect(() => {
    if (state) document.documentElement.dataset.theme = state.theme;
  }, [state?.theme]);

  // --- Chrome height reporting (critical for WebContentsView placement) ---
  const reportChromeHeight = useCallback(() => {
    if (!window.veil) return;
    if (overlayRef.current) {
      // Panel / new-tab page open: native page view pushed below the window.
      void window.veil.setChromeHeight(window.innerHeight);
    } else if (chromeRef.current) {
      void window.veil.setChromeHeight(Math.ceil(chromeRef.current.getBoundingClientRect().height));
    }
  }, []);

  useEffect(() => {
    reportChromeHeight();
    const el = chromeRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => reportChromeHeight());
    ro.observe(el);
    const onResize = () => reportChromeHeight();
    window.addEventListener('resize', onResize);
    return () => { ro.disconnect(); window.removeEventListener('resize', onResize); };
  }, [reportChromeHeight, panel, state, onboardingOpen]);

  // --- Address bar sync + focus event -------------------------------------
  const activeTab: TabState | undefined = state?.tabs.find((t) => t.id === state.activeTabId)
    ?? state?.tabs.find((t) => t.active);
  const isNewTabPage = !activeTab || activeTab.url === 'about:blank' || activeTab.url === '';
  const showOnboarding = onboardingOpen && isNewTabPage && !panel;
  overlayRef.current = !!panel || isNewTabPage || showOnboarding;

  useEffect(() => {
    if (!addressFocused && activeTab) setAddress(activeTab.url === 'about:blank' ? '' : activeTab.url);
  }, [activeTab?.id, activeTab?.url, addressFocused]);

  useEffect(() => {
    const onFocusAddress = () => {
      if (onboardingOpen) return;
      setPanel(null);
      addressRef.current?.focus();
      addressRef.current?.select();
    };
    window.addEventListener('veil:focus-address', onFocusAddress);
    return () => window.removeEventListener('veil:focus-address', onFocusAddress);
  }, [onboardingOpen]);

  // Profile menu: close on outside click.
  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [profileMenuOpen]);

  // Keyboard: only Ctrl/Cmd+L is handled here. Ctrl+T/W/R etc. are handled
  // by the main process (global shortcuts / menu accelerators) — handling
  // them in both places would double-fire (e.g. two new tabs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l' && !onboardingOpen) {
        e.preventDefault();
        setPanel(null);
        addressRef.current?.focus();
        addressRef.current?.select();
      }
      if (e.key === 'Escape') { setPanel(null); setProfileMenuOpen(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onboardingOpen]);

  if (bridgeMissing) {
    return (
      <div className="app app-error" style={{ display: 'flex', flexDirection: 'column', height: '100vh', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
        <h1>Veil Browser</h1>
        <p>The secure bridge (<code>window.veil</code>) is unavailable. Veil must run inside its Electron shell — opening this page in a regular browser will not work.</p>
      </div>
    );
  }
  if (!state) {
    return (
      <div className="app app-loading" style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center' }}>
        <span className="spinner" aria-label="Loading" /> Loading Veil…
      </div>
    );
  }

  const veil = window.veil;
  const activeProfile: Profile | undefined =
    state.profiles.find((p) => p.id === state.activeProfileId) ?? state.profiles[0];
  const profileOf = (id: string) => state.profiles.find((p) => p.id === id);
  const isHttps = !!activeTab && activeTab.url.startsWith('https://');
  const isBookmarked = !!activeTab && state.bookmarks.some(
    (b) => b.profileId === activeTab.profileId && b.url === activeTab.url);
  const blocked = activeProfile ? (state.blockedTrackers[activeProfile.id] ?? 0) : 0;
  const proxy = activeProfile ? state.proxyStatus[activeProfile.id] : undefined;
  const proxyConfigured = !!activeProfile && activeProfile.proxy.type !== 'none';
  const activeDownloads = state.downloads.filter(
    (d) => d.state === 'progressing' || d.state === 'paused').length;

  const submitAddress = () => {
    const input = address.trim();
    if (!input) return;
    setPanel(null);
    if (activeTab) void veil.navigate(activeTab.id, input);
    else void veil.newTab(state.activeProfileId, input);
    addressRef.current?.blur();
  };

  const togglePanel = (p: PanelName) => {
    setProfileMenuOpen(false);
    setPanel((cur) => (cur === p ? null : p));
  };

  const PanelComponent = panel ? PANEL_COMPONENTS[panel] : null;

  return (
    <div className="app" style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
      <div ref={chromeRef} className="chrome" style={{ flex: '0 0 auto' }}>
        {/* ---------------- Update banner ---------------- */}
        {state.updateAvailable && dismissedUpdate !== state.updateAvailable.version && (
          <div className="update-banner" role="status"
            style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', fontSize: 13, background: 'var(--accent-soft)', borderBottom: '1px solid var(--border)' }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              Veil Browser <strong>v{state.updateAvailable.version}</strong> available
            </span>
            <button className="update-banner-download"
              onClick={() => { if (state.updateAvailable) void veil.openExternal(state.updateAvailable.url); }}>
              Download
            </button>
            <button className="update-banner-dismiss" aria-label="Dismiss update notice"
              onClick={() => setDismissedUpdate(state.updateAvailable?.version ?? null)}
              style={{ flex: '0 0 auto' }}>×</button>
          </div>
        )}
        {/* ---------------- Tab bar ---------------- */}
        <div className="tabbar" role="tablist" aria-label="Tabs"
          style={{ display: 'flex', alignItems: 'flex-end', gap: 4, padding: '6px 8px 0', overflowX: 'auto' }}>
          {state.tabs.map((tab) => {
            const prof = profileOf(tab.profileId);
            const isActive = tab.id === state.activeTabId;
            return (
              <div key={tab.id} role="tab" aria-selected={isActive}
                className={`tab${isActive ? ' tab-active' : ''}`}
                title={`${tab.title || tab.url}${prof ? ` — ${prof.name}` : ''}`}
                onClick={() => { setPanel(null); void veil.selectTab(tab.id); }}
                onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void veil.closeTab(tab.id); } }}
                style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: 220, flex: '1 1 160px', cursor: 'pointer', padding: '6px 8px' }}>
                <span className="profile-dot" title={prof?.name}
                  style={{ width: 8, height: 8, borderRadius: '50%', flex: '0 0 auto', background: prof?.color ?? '#888' }} />
                {tab.loading
                  ? <span className="spinner tab-spinner" aria-label="Loading" style={{ flex: '0 0 auto' }} />
                  : tab.favicon
                    ? <TabFavicon src={tab.favicon} />
                    : <span className="tab-favicon-fallback" style={{ flex: '0 0 auto', width: 16, textAlign: 'center' }}>◎</span>}
                <span className="tab-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                  {tab.title || hostOf(tab.url) || 'New tab'}
                </span>
                <button className="tab-close" aria-label={`Close tab ${tab.title || ''}`}
                  onClick={(e) => { e.stopPropagation(); void veil.closeTab(tab.id); }}
                  style={{ flex: '0 0 auto' }}>×</button>
              </div>
            );
          })}
          <button className="tab-new nav-btn" aria-label="New tab" title="New tab (Ctrl+T)"
            onClick={() => { setPanel(null); void veil.newTab(state.activeProfileId); }}>+</button>
          <button className="nav-btn window-new" aria-label="New window" title="New window"
            onClick={() => void veil.newWindow()}>⧉</button>
        </div>

        {/* ---------------- Toolbar ---------------- */}
        <div className="toolbar" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px' }}>
          <button className="nav-btn" aria-label="Back" title="Back"
            disabled={!activeTab?.canGoBack}
            onClick={() => activeTab && void veil.back(activeTab.id)}>←</button>
          <button className="nav-btn" aria-label="Forward" title="Forward"
            disabled={!activeTab?.canGoForward}
            onClick={() => activeTab && void veil.forward(activeTab.id)}>→</button>
          {activeTab?.loading ? (
            <button className="nav-btn" aria-label="Stop loading" title="Stop"
              onClick={() => void veil.stop(activeTab.id)}>✕</button>
          ) : (
            <button className="nav-btn" aria-label="Reload" title="Reload (Ctrl+R)"
              disabled={!activeTab}
              onClick={() => activeTab && void veil.reload(activeTab.id)}>⟳</button>
          )}

          <div className="addressbar" style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0, padding: '0 8px' }}>
            <span className={`security-indicator ${isHttps ? 'secure' : 'insecure'}`}
              title={activeTab ? (isHttps ? 'Connection is encrypted (HTTPS)' : 'Connection is not encrypted') : 'No page loaded'}
              style={{ flex: '0 0 auto', fontSize: 12, whiteSpace: 'nowrap' }}>
              {!activeTab || !activeTab.url || activeTab.url.startsWith('about:') ? '🛡 Veil' : isHttps ? '✓ Secure' : '⚠ Not secure'}
            </span>
            <input ref={addressRef} className="address-input" type="text" spellCheck={false}
              aria-label="Address and search bar"
              placeholder="Search or enter address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onFocus={(e) => { setAddressFocused(true); e.target.select(); }}
              onBlur={() => setAddressFocused(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitAddress();
                if (e.key === 'Escape') {
                  setAddress(activeTab && activeTab.url !== 'about:blank' ? activeTab.url : '');
                  addressRef.current?.blur();
                }
              }}
              style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none' }} />
            <button className={`nav-btn bookmark-btn${isBookmarked ? ' bookmarked' : ''}`}
              aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              title={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              disabled={!activeTab || !/^https?:\/\//.test(activeTab.url)}
              onClick={() => {
                if (!activeTab) return;
                if (isBookmarked) {
                  const bm = state.bookmarks.find(
                    (b) => b.profileId === activeTab.profileId && b.url === activeTab.url);
                  if (bm) { void veil.removeBookmark(bm.id); showToast('Bookmark removed'); }
                } else {
                  void veil.addBookmark(activeTab.id); showToast('Bookmark added ★');
                }
              }}>{isBookmarked ? '★' : '☆'}</button>
          </div>

          <button className="nav-btn privacy-indicator" title="Privacy Center — trackers blocked this session for this profile"
            onClick={() => togglePanel('privacy')} style={{ whiteSpace: 'nowrap' }}>
            ⛨ {blocked} blocked
          </button>
          {proxyConfigured && (
            <span className={`proxy-indicator ${proxy?.ok ? 'proxy-ok' : 'proxy-bad'}`}
              title={proxy?.message ?? 'Proxy status unknown'}
              style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
              {proxy?.ok ? 'Proxy ✓' : 'Proxy ✕'}
            </span>
          )}

          {/* Profile switcher */}
          <div ref={profileMenuRef} className="profile-switcher" style={{ position: 'relative', flex: '0 0 auto' }}>
            <button className="nav-btn profile-btn" aria-haspopup="menu" aria-expanded={profileMenuOpen}
              title="Switch profile"
              onClick={() => setProfileMenuOpen((o) => !o)}
              style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="profile-dot" style={{ width: 10, height: 10, borderRadius: '50%', background: activeProfile?.color ?? '#888' }} />
              <span>{activeProfile?.icon} {activeProfile?.name ?? 'Profile'}</span>
              <span aria-hidden>▾</span>
            </button>
            {profileMenuOpen && (
              <div className="profile-menu" role="menu"
                style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 50, minWidth: 220, padding: 6 }}>
                {state.profiles.map((p) => (
                  <button key={p.id} role="menuitem" className="profile-menu-item"
                    onClick={() => { setProfileMenuOpen(false); setPanel(null); void veil.selectProfile(p.id); }}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '6px 8px' }}>
                    <span className="profile-dot" style={{ width: 10, height: 10, borderRadius: '50%', background: p.color }} />
                    <span style={{ flex: 1 }}>{p.icon} {p.name}</span>
                    {p.id === state.activeProfileId && <span aria-label="Active">✓</span>}
                  </button>
                ))}
                <button role="menuitem" className="profile-menu-item"
                  onClick={() => { setProfileMenuOpen(false); setPanel('profiles'); }}
                  style={{ width: '100%', textAlign: 'left', padding: '6px 8px' }}>
                  Manage profiles…
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ---------------- Panel nav ---------------- */}
        <nav className="panel-nav" aria-label="Browser sections"
          style={{ display: 'flex', gap: 2, padding: '0 8px 6px', overflowX: 'auto' }}>
          {PANELS.map((p) => (
            <button key={p.id}
              className={`panel-nav-btn${panel === p.id ? ' panel-nav-active' : ''}`}
              aria-pressed={panel === p.id}
              onClick={() => togglePanel(p.id)}
              style={{ whiteSpace: 'nowrap' }}>
              <span aria-hidden>{p.icon}</span> {p.label}
              {p.id === 'downloads' && activeDownloads > 0
                ? <span className="badge downloads-badge" aria-label={`${activeDownloads} active downloads`}>{activeDownloads}</span>
                : null}
              {p.id === 'premium' && state.entitlement.tier === 'premium' ? ' ✓' : ''}
            </button>
          ))}
          <span className="engine-indicator" title="Browsing engine"
            style={{ marginLeft: 'auto', alignSelf: 'center', fontSize: 12, whiteSpace: 'nowrap' }}>
            Chromium {state.versions.chrome} · {activeProfile?.name}
            {state.entitlement.tier === 'premium' ? ' · Premium' : ' · Free'}
          </span>
        </nav>
      </div>

      {/* ---------------- Panel / welcome / page area ---------------- */}
      {PanelComponent ? (
        <main className="panel" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          <PanelComponent state={state} />
        </main>
      ) : isNewTabPage ? (
        <main className="welcome">
          <div className="welcome-logo" aria-hidden>V</div>
          <h1 className="welcome-title">Veil</h1>
          <p className="welcome-tagline">One browser. Multiple profiles. More control.</p>
          <form className="welcome-search"
            onSubmit={(e) => {
              e.preventDefault();
              const input = welcomeInput.trim();
              if (!input) return;
              setWelcomeInput('');
              if (activeTab) void veil.navigate(activeTab.id, input);
              else void veil.newTab(state.activeProfileId, input);
            }}>
            <input className="address-input welcome-input" type="text" autoFocus spellCheck={false}
              aria-label="Search or enter address" placeholder="Search privately or enter address…"
              value={welcomeInput} onChange={(e) => setWelcomeInput(e.target.value)} />
            <button type="submit" className="btn btn-primary welcome-go">Go</button>
          </form>
          <div className="quick-links">
            {[
              ['YouTube', 'https://youtube.com', '▶'],
              ['DuckDuckGo', 'https://duckduckgo.com', '🦆'],
              ['GitHub', 'https://github.com', '⌘'],
              ['X', 'https://x.com', '𝕏'],
              ['Wikipedia', 'https://wikipedia.org', 'W'],
              ['Gmail', 'https://mail.google.com', '✉'],
            ].map(([label, url, glyph]) => (
              <button key={url} className="quick-link"
                onClick={() => activeTab ? void veil.navigate(activeTab.id, url) : void veil.newTab(state.activeProfileId, url)}>
                <span className="quick-link-glyph" aria-hidden>{glyph}</span>
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="welcome-stats">
            <span className="stat-chip">🛡 {blocked} trackers blocked</span>
            <span className="stat-chip">
              <span className="profile-dot" style={{ background: activeProfile?.color }} />
              {activeProfile?.icon} {activeProfile?.name} profile
            </span>
            <span className="stat-chip">{state.profiles.length} / {state.entitlement.maxProfiles} profiles</span>
            <span className="stat-chip">Chromium {state.versions.chrome}</span>
          </div>
          <p className="welcome-hint">Tip: Ctrl+T new tab · Ctrl+L address bar · each profile keeps its own logins &amp; cookies</p>
        </main>
      ) : (
        // Native WebContentsView occupies this area (positioned by main via
        // setChromeHeight). Keep the placeholder so layout height is real.
        <main className="page-area" style={{ flex: 1, minHeight: 0 }} aria-hidden />
      )}

      {showOnboarding && (
        <div className="onboarding" role="dialog" aria-modal="true" aria-label="Welcome to Veil"
          style={{ position: 'fixed', inset: 0, zIndex: 90, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, background: 'rgba(4,6,12,0.62)', backdropFilter: 'blur(6px)' }}>
          <div className="onboarding-card card"
            style={{ width: 'min(520px, 94vw)', padding: '34px 36px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <div className="welcome-logo" aria-hidden>V</div>
            <p className="onboarding-kicker" style={{ margin: 0, fontSize: 12, letterSpacing: '0.14em', textTransform: 'uppercase', opacity: 0.7 }}>
              Welcome to Veil · Step {onboardingStep + 1} of {ONBOARDING_STEPS.length}
            </p>
            <h2 className="onboarding-title" style={{ margin: 0, fontSize: 24 }}>
              <span aria-hidden>{ONBOARDING_STEPS[onboardingStep].icon}</span>{' '}
              {ONBOARDING_STEPS[onboardingStep].title}
            </h2>
            <p className="onboarding-body" style={{ margin: 0, lineHeight: 1.6, opacity: 0.88 }}>
              {ONBOARDING_STEPS[onboardingStep].body}
            </p>
            <div className="onboarding-dots" aria-hidden style={{ display: 'flex', gap: 7 }}>
              {ONBOARDING_STEPS.map((_, i) => (
                <span key={i} className={`onboarding-dot${i === onboardingStep ? ' onboarding-dot-active' : ''}`}
                  style={{ width: i === onboardingStep ? 22 : 8, height: 8, borderRadius: 999,
                    background: i === onboardingStep ? 'var(--accent, #7c6cff)' : 'rgba(140,150,175,0.4)',
                    transition: 'width 0.2s ease, background 0.2s ease' }} />
              ))}
            </div>
            <div className="onboarding-actions" style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 4 }}>
              {onboardingStep > 0 && (
                <button className="btn" onClick={() => setOnboardingStep((v) => v - 1)}>Back</button>
              )}
              {onboardingStep < ONBOARDING_STEPS.length - 1 ? (
                <button className="btn btn-primary" autoFocus
                  onClick={() => setOnboardingStep((v) => v + 1)}>Next</button>
              ) : (
                <button className="btn btn-primary" autoFocus
                  onClick={() => { finishOnboarding(); showToast('Welcome to Veil 🛡'); }}>
                  Get started
                </button>
              )}
              <button className="btn btn-ghost" onClick={finishOnboarding}>Skip</button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div key={toast.id} className={`toast toast-${toast.kind}`} role="status" aria-live="polite"
          style={{ position: 'fixed', left: '50%', bottom: 26, transform: 'translateX(-50%)', zIndex: 120,
            display: 'flex', alignItems: 'center', gap: 12, maxWidth: 'min(560px, 92vw)',
            padding: '11px 16px', borderRadius: 999, fontSize: 13.5,
            background: toast.kind === 'error' ? 'rgba(120,28,36,0.94)' : 'rgba(24,30,48,0.94)',
            color: '#fff', boxShadow: '0 16px 44px rgba(0,0,0,0.45)' }}>
          <span style={{ overflowWrap: 'anywhere' }}>{toast.message}</span>
          <button className="toast-close" aria-label="Dismiss" onClick={() => setToast(null)}
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 15, lineHeight: 1 }}>×</button>
        </div>
      )}
    </div>
  );
}

export default function App(): React.JSX.Element {
  return (
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  );
}
