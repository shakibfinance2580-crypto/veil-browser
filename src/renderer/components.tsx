import React, { useEffect, useMemo, useState } from 'react';
import type { AppState, PrivacyConfig, Profile, ProxyConfig, ProxyType } from '../shared/types';

type Props = { state: AppState };

const activeProfile = (s: AppState): Profile | undefined =>
  s.profiles.find((p) => p.id === s.activeProfileId) ?? s.profiles[0];

const fmtBytes = (n: number): string => {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
};
const fmtDate = (t?: number): string => (t ? new Date(t).toLocaleString() : '—');
const errMsg = (e: unknown, fallback: string): string =>
  e instanceof Error && e.message ? `${fallback} (${e.message})` : fallback;

/* ---------------- Shared UI helpers ---------------- */

function PanelHeader({ title, subtitle, badge }: {
  title: string; subtitle: React.ReactNode; badge?: React.ReactNode;
}) {
  return (
    <div className="panel-header">
      <div>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <p className="panel-subtitle">{subtitle}</p>
      </div>
      {badge ? <span className="badge" style={{ flex: '0 0 auto' }}>{badge}</span> : null}
    </div>
  );
}

function Notice({ kind, children }: { kind: 'error' | 'success'; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p className={kind === 'error' ? 'error-box' : 'success-box'}
      role={kind === 'error' ? 'alert' : 'status'}
      style={{ padding: '10px 14px', borderRadius: 10, border: '1px solid', margin: '0 0 14px' }}>
      {children}
    </p>
  );
}

/** In-app confirmation modal replacing window.confirm. Escape / backdrop cancels. */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', pending = false, onCancel, onConfirm }: {
  open: boolean; title: string; message: string; confirmLabel?: string;
  pending?: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !pending) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pending, onCancel]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" role="presentation"
      style={{
        position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center',
        background: 'rgba(4, 6, 12, 0.62)', backdropFilter: 'blur(3px)', padding: 20,
      }}
      onClick={() => { if (!pending) onCancel(); }}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-label={title}
        style={{
          width: 'min(440px, 100%)', borderRadius: 16, padding: 22,
          background: 'var(--surface-solid, #171b26)', color: 'var(--text, inherit)',
          border: '1px solid var(--border, rgba(127,127,127,.3))',
          boxShadow: '0 24px 64px rgba(0,0,0,.5)',
        }}
        onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 10px', fontSize: 17 }}>{title}</h3>
        <p style={{ margin: '0 0 20px', lineHeight: 1.6, opacity: 0.88 }}>{message}</p>
        <div className="modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button className="btn" autoFocus disabled={pending} onClick={onCancel}>Cancel</button>
          <button className="btn btn-danger" disabled={pending} onClick={onConfirm}>
            {pending ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function Toggle({ label, desc, checked, disabled, onChange }: {
  label: string; desc?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="row" style={{
      justifyContent: 'space-between', gap: 16, padding: '10px 0',
      cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1,
    }}>
      <span>
        <span style={{ display: 'block', fontWeight: 600 }}>{label}</span>
        {desc ? <span className="hint" style={{ display: 'block', marginTop: 2 }}>{desc}</span> : null}
      </span>
      <input className="toggle" type="checkbox" checked={checked} disabled={disabled} aria-label={label}
        onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card" style={{ padding: 18, marginBottom: 16 }}>
      <h3 style={{ margin: '0 0 12px', fontSize: 16 }}>{title}</h3>
      {children}
    </section>
  );
}

const ICONS = ['◆', '●', '▲', '■', '★', '⬢', '⚑', '◐'];
const COLORS = ['#7c5cff', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#64748b', '#111827'];

/* ---------------- Profiles ---------------- */
export function ProfilesPanel({ state }: Props) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(ICONS[0]);
  const [color, setColor] = useState(COLORS[0]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [renames, setRenames] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(''); // 'create' | 'rename:<id>' | 'switch:<id>' | 'delete:<id>'
  const [toDelete, setToDelete] = useState<Profile | null>(null);
  const limit = state.entitlement.maxProfiles;
  const atLimit = state.profiles.length >= limit;

  const create = async () => {
    if (pending) return;
    setError(''); setNotice('');
    const trimmed = name.trim();
    if (!trimmed) { setError('Enter a profile name first.'); return; }
    if (trimmed.length > 40) { setError('Profile name must be 40 characters or fewer.'); return; }
    if (atLimit) { setError(`Profile limit reached (${limit} on the ${state.entitlement.tier} plan).`); return; }
    setPending('create');
    try {
      const r = await window.veil.createProfile(trimmed, icon, color);
      if (!r.ok) setError(r.error ?? `Profile limit reached (${limit} on the ${state.entitlement.tier} plan).`);
      else { setName(''); setNotice(`Profile “${trimmed}” created with its own isolated storage partition.`); }
    } catch (e) { setError(errMsg(e, 'Could not create the profile.')); }
    finally { setPending(''); }
  };

  const rename = async (p: Profile) => {
    const next = (renames[p.id] ?? '').trim();
    if (!next || pending) return;
    if (next.length > 40) { setError('Profile name must be 40 characters or fewer.'); return; }
    setError(''); setNotice(''); setPending(`rename:${p.id}`);
    try {
      const r = await window.veil.updateProfile(p.id, { name: next });
      if (!r.ok) setError(r.error ?? 'Rename failed.');
      else { setRenames((m) => ({ ...m, [p.id]: '' })); setNotice(`Profile renamed to “${next}”.`); }
    } catch (e) { setError(errMsg(e, 'Rename failed.')); }
    finally { setPending(''); }
  };

  const doDelete = async () => {
    if (!toDelete || pending) return;
    setError(''); setNotice(''); setPending(`delete:${toDelete.id}`);
    try {
      const r = await window.veil.deleteProfile(toDelete.id);
      if (!r.ok) setError(r.error ?? 'Delete failed.');
      else setNotice(`Profile “${toDelete.name}” and its isolated data were deleted.`);
      setToDelete(null);
    } catch (e) { setError(errMsg(e, 'Delete failed.')); setToDelete(null); }
    finally { setPending(''); }
  };

  return (
    <div className="panel">
      <PanelHeader title="Profiles"
        badge={`${state.profiles.length} / ${limit} · ${state.entitlement.tier}`}
        subtitle="Each profile has genuinely isolated cookies, cache, site storage, history, bookmarks, downloads, privacy settings and proxy settings (separate Chromium storage partition)." />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{notice}</Notice>

      <Section title="Your profiles">
        {state.profiles.map((p) => {
          const hist = state.history.filter((h) => h.profileId === p.id).length;
          const marks = state.bookmarks.filter((b) => b.profileId === p.id).length;
          const dls = state.downloads.filter((d) => d.profileId === p.id).length;
          const isActive = p.id === state.activeProfileId;
          return (
            <div key={p.id} className="card row" style={{ gap: 14, alignItems: 'center', padding: 14, marginBottom: 10, flexWrap: 'wrap' }}>
              <span aria-hidden style={{
                width: 44, height: 44, borderRadius: 12, background: p.color, color: '#fff',
                display: 'grid', placeItems: 'center', fontSize: 20, flex: '0 0 auto',
              }}>{p.icon}</span>
              <div style={{ flex: '1 1 220px', minWidth: 200 }}>
                <div className="row" style={{ gap: 8, alignItems: 'center' }}>
                  <strong>{p.name}</strong>
                  {isActive ? <span className="badge">Active</span> : null}
                  <span className="badge">Chromium</span>
                </div>
                <div className="hint" style={{ marginTop: 4 }}>
                  {hist} history · {marks} bookmarks · {dls} downloads · created {fmtDate(p.createdAt)}
                </div>
                <div className="hint">Partition: persist:veil-{p.id}</div>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input className="input" aria-label={`Rename ${p.name}`} placeholder="New name" maxLength={40}
                  value={renames[p.id] ?? ''} style={{ width: 140 }} disabled={!!pending}
                  onChange={(e) => setRenames((m) => ({ ...m, [p.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') void rename(p); }} />
                <button className="btn" disabled={!renames[p.id]?.trim() || !!pending}
                  onClick={() => void rename(p)}>
                  {pending === `rename:${p.id}` ? 'Renaming…' : 'Rename'}
                </button>
                {!isActive && (
                  <button className="btn btn-primary" disabled={!!pending}
                    onClick={async () => {
                      setError(''); setPending(`switch:${p.id}`);
                      try { await window.veil.selectProfile(p.id); }
                      catch (e) { setError(errMsg(e, 'Could not switch profile.')); }
                      finally { setPending(''); }
                    }}>
                    {pending === `switch:${p.id}` ? 'Switching…' : 'Switch'}
                  </button>
                )}
                <button className="btn btn-danger" disabled={state.profiles.length <= 1 || !!pending}
                  title={state.profiles.length <= 1 ? 'You need at least one profile' : 'Delete profile'}
                  onClick={() => setToDelete(p)}>Delete</button>
              </div>
            </div>
          );
        })}
      </Section>

      <Section title="Create profile">
        {atLimit ? (
          <p style={{ marginTop: 0 }}>
            You have reached the {state.entitlement.tier} limit of {limit} profiles.
            {state.entitlement.tier === 'free' ? ' Premium raises the limit to 10 — see the Premium section.' : ''}
          </p>
        ) : null}
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input className="input" placeholder="Profile name (e.g. Work)" value={name} maxLength={40}
            disabled={atLimit || !!pending} aria-label="New profile name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void create(); }} style={{ flex: '1 1 200px' }} />
          <span className="row" style={{ gap: 6 }} aria-label="Profile icon">
            {ICONS.map((i) => (
              <button key={i} type="button" className="btn" aria-pressed={icon === i} disabled={!!pending}
                style={{ outline: icon === i ? '2px solid currentColor' : undefined, minWidth: 38 }}
                onClick={() => setIcon(i)}>{i}</button>
            ))}
          </span>
          <span className="row" style={{ gap: 6 }} aria-label="Profile colour">
            {COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={color === c} disabled={!!pending}
                onClick={() => setColor(c)}
                style={{
                  width: 28, height: 28, borderRadius: '50%', background: c, cursor: 'pointer',
                  border: color === c ? '3px solid currentColor' : '1px solid rgba(127,127,127,.4)',
                }} />
            ))}
          </span>
          <button className="btn btn-primary" disabled={atLimit || !!pending || !name.trim()}
            onClick={() => void create()}>
            {pending === 'create' ? 'Creating…' : 'Create profile'}
          </button>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>Name up to 40 characters. A new profile starts empty — no cookies or logins are copied from other profiles.</p>
      </Section>

      <ConfirmDialog open={!!toDelete} title="Delete profile?"
        message={toDelete ? `Delete profile “${toDelete.name}” and its isolated cookies, cache, history and bookmarks? This cannot be undone.` : ''}
        confirmLabel="Delete profile" pending={pending.startsWith('delete:')}
        onCancel={() => setToDelete(null)} onConfirm={() => void doDelete()} />
    </div>
  );
}

/* ---------------- Privacy ---------------- */
const UA_PRESETS: { label: string; value: string }[] = [
  { label: 'Default (Chromium)', value: '' },
  { label: 'Chrome on Windows', value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36' },
  { label: 'Firefox on Windows', value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0' },
  { label: 'Safari on macOS', value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15' },
];

export function PrivacyPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [cfg, setCfg] = useState<PrivacyConfig | null>(profile?.privacy ?? null);
  const [uaText, setUaText] = useState(profile?.privacy.userAgent ?? '');
  const [dnsText, setDnsText] = useState(profile?.privacy.secureDnsServer ?? '');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState<'site' | 'history' | null>(null);
  const profileId = profile?.id;

  // Sync only on profile switch. Syncing on every state push would overwrite
  // in-progress typing (UA / DNS fields) with a stale echo from main.
  useEffect(() => {
    const p = state.profiles.find((x) => x.id === profileId);
    if (p) {
      setCfg(p.privacy); setUaText(p.privacy.userAgent);
      setDnsText(p.privacy.secureDnsServer ?? ''); setNotice(''); setError('');
    }
  }, [profileId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!profile || !cfg) return <div className="panel"><PanelHeader title="Privacy Center" subtitle="No profile available." /></div>;

  const apply = async (next: PrivacyConfig) => {
    if (busy) return;
    const prev = cfg;
    setCfg(next); setError(''); setBusy(true);
    try { await window.veil.setPrivacy(profile.id, next); }
    catch (e) {
      setCfg(prev); setUaText(prev.userAgent); setDnsText(prev.secureDnsServer ?? '');
      setError(errMsg(e, 'Could not save the privacy setting — reverted.'));
    } finally { setBusy(false); }
  };
  const set = <K extends keyof PrivacyConfig>(key: K, value: PrivacyConfig[K]) => void apply({ ...cfg, [key]: value });
  const blocked = state.blockedTrackers[profile.id] ?? 0;

  const doClear = async () => {
    if (!confirmClear || busy) return;
    const kind = confirmClear;
    setBusy(true); setError(''); setNotice('');
    try {
      if (kind === 'site') { await window.veil.clearSiteData(profile.id); setNotice('Site data cleared for this profile.'); }
      else { await window.veil.clearHistory(profile.id); setNotice('History cleared for this profile.'); }
      setConfirmClear(null);
    } catch (e) { setError(errMsg(e, 'Clearing data failed.')); setConfirmClear(null); }
    finally { setBusy(false); }
  };

  const commitUa = () => { if (uaText !== cfg.userAgent) set('userAgent', uaText.trim()); };
  const commitDns = () => {
    const v = dnsText.trim();
    if (v && !/^https:\/\//i.test(v)) { setError('Secure DNS server must be an https:// DNS-over-HTTPS template URL.'); return; }
    if (v !== (cfg.secureDnsServer ?? '')) set('secureDnsServer', v || undefined);
  };

  return (
    <div className="panel">
      <PanelHeader title="Privacy Control Center"
        badge={`${blocked} tracker${blocked === 1 ? '' : 's'} blocked`}
        subtitle={<>Settings for <strong>{profile.name}</strong> only. Changes apply immediately to this profile’s session.</>} />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{notice}</Notice>

      <Section title="Fingerprinting & tracking">
        <Toggle label="Canvas fingerprinting protection" desc="Adds per-session noise to canvas readback so sites cannot use it as a stable identifier."
          checked={cfg.canvasProtection} disabled={busy} onChange={(v) => set('canvasProtection', v)} />
        <Toggle label="WebGL privacy controls" desc="Masks the real GPU renderer/vendor strings exposed through WebGL."
          checked={cfg.webglProtection} disabled={busy} onChange={(v) => set('webglProtection', v)} />
        <Toggle label="WebRTC leak protection" desc="Restricts WebRTC to non-host / proxied candidates so your local IP is not exposed. Applies fully after restart."
          checked={cfg.webrtcProtection} disabled={busy} onChange={(v) => set('webrtcProtection', v)} />
        <Toggle label="Block third-party cookies" desc="Strips Set-Cookie from cross-site responses in this profile."
          checked={cfg.blockThirdPartyCookies} disabled={busy} onChange={(v) => set('blockThirdPartyCookies', v)} />
        <Toggle label="Tracking protection" desc="Blocks known tracker domains at the network layer."
          checked={cfg.trackingProtection} disabled={busy} onChange={(v) => set('trackingProtection', v)} />
        <Toggle label="Do Not Track" desc="Sends the DNT: 1 header with requests."
          checked={cfg.doNotTrack} disabled={busy} onChange={(v) => set('doNotTrack', v)} />
      </Section>

      <Section title="Content & transport security">
        <Toggle label="JavaScript enabled" desc="Turning this off applies to newly opened tabs in this profile; already-open tabs keep their current setting until reopened."
          checked={cfg.javascriptEnabled} disabled={busy} onChange={(v) => set('javascriptEnabled', v)} />
        <Toggle label="HTTPS-only mode" desc="Upgrades http:// navigations to https:// where possible."
          checked={cfg.httpsOnly} disabled={busy} onChange={(v) => set('httpsOnly', v)} />
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
          <label htmlFor="veil-dns" style={{ fontWeight: 600 }}>Secure DNS</label>
          <select id="veil-dns" className="select" value={cfg.secureDns} disabled={busy}
            onChange={(e) => set('secureDns', e.target.value as PrivacyConfig['secureDns'])}>
            <option value="off">Off (system DNS)</option>
            <option value="automatic">Automatic (opportunistic DoH)</option>
            <option value="secure">Secure (custom DoH server)</option>
          </select>
          {cfg.secureDns === 'secure' ? (
            <input className="input" placeholder="https://dns.example/dns-query" style={{ flex: '1 1 260px' }}
              value={dnsText} aria-label="Secure DNS server template" disabled={busy}
              onChange={(e) => setDnsText(e.target.value)}
              onBlur={commitDns}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
          ) : null}
        </div>
        <p className="hint">Secure DNS is configured at browser startup; restart Veil for a change here to take full effect. Custom server applies when you leave the field.</p>
      </Section>

      <Section title="User-Agent">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <select className="select" aria-label="User-Agent preset" disabled={busy}
            value={UA_PRESETS.some((u) => u.value === cfg.userAgent) ? cfg.userAgent : '__custom'}
            onChange={(e) => {
              if (e.target.value === '__custom') return;
              setUaText(e.target.value); set('userAgent', e.target.value);
            }}>
            {UA_PRESETS.map((u) => <option key={u.label} value={u.value}>{u.label}</option>)}
            <option value="__custom">Custom (type below)</option>
          </select>
          <input className="input" placeholder="Custom User-Agent (empty = default Chromium)"
            value={uaText} style={{ flex: '1 1 320px' }} aria-label="Custom User-Agent" disabled={busy}
            onChange={(e) => setUaText(e.target.value)}
            onBlur={commitUa}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        </div>
        <p className="hint">Sent with requests from this profile and reported to pages as navigator.userAgent. Custom text applies when you leave the field or press Enter.</p>
      </Section>

      <Section title="Website permissions">
        {(['media', 'geolocation', 'notifications'] as const).map((perm) => (
          <div key={perm} className="row" style={{ justifyContent: 'space-between', padding: '8px 0', gap: 16 }}>
            <span style={{ textTransform: 'capitalize', fontWeight: 600 }}>
              {perm === 'media' ? 'Camera & microphone' : perm}
            </span>
            <select className="select" aria-label={`${perm} permission`} disabled={busy}
              value={cfg.permissions[perm] ?? 'ask'}
              onChange={(e) => void apply({ ...cfg, permissions: { ...cfg.permissions, [perm]: e.target.value as 'allow' | 'deny' | 'ask' } })}>
              <option value="ask">Ask</option>
              <option value="allow">Allow</option>
              <option value="deny">Deny</option>
            </select>
          </div>
        ))}
        <p className="hint" style={{ marginBottom: 0 }}>“Ask” currently denies the request (no prompt dialog yet) — choose Allow only for sites you trust.</p>
      </Section>

      <Section title="Clear data for this profile">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-danger" disabled={busy} onClick={() => setConfirmClear('site')}>Clear site data</button>
          <button className="btn btn-danger" disabled={busy} onClick={() => setConfirmClear('history')}>Clear history</button>
        </div>
      </Section>

      <ConfirmDialog open={confirmClear !== null}
        title={confirmClear === 'site' ? 'Clear site data?' : 'Clear history?'}
        message={confirmClear === 'site'
          ? `Clear cookies, cache and site storage for “${profile.name}”? You will be signed out of sites in this profile.`
          : `Clear browsing history for “${profile.name}”? This cannot be undone.`}
        confirmLabel={confirmClear === 'site' ? 'Clear site data' : 'Clear history'}
        pending={busy}
        onCancel={() => setConfirmClear(null)} onConfirm={() => void doClear()} />
    </div>
  );
}

/* ---------------- Proxy ---------------- */
export function ProxyPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [form, setForm] = useState<ProxyConfig | null>(profile?.proxy ?? null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [clearPassword, setClearPassword] = useState(false);
  const profileId = profile?.id;

  // Sync when switching profiles, not on every state push (would wipe typed password).
  useEffect(() => {
    const p = state.profiles.find((x) => x.id === profileId);
    if (p) { setForm({ ...p.proxy, password: '' }); setMessage(''); setError(''); setClearPassword(false); }
  }, [profileId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!profile || !form) return <div className="panel"><PanelHeader title="Proxy Manager" subtitle="No profile available." /></div>;
  const status = state.proxyStatus[profile.id];
  const patch = (p: Partial<ProxyConfig>) => setForm({ ...form, ...p });

  const validate = (): string => {
    if (form.type === 'none') return '';
    const host = form.host.trim();
    if (!host) return 'Enter the proxy host (e.g. proxy.example.com).';
    if (/[\s/:@]/.test(host)) return 'Host must be a hostname or IP only — no scheme, port, path or credentials.';
    if (!Number.isInteger(form.port) || form.port < 1 || form.port > 65535) return 'Port must be a number between 1 and 65535.';
    return '';
  };

  const dirty = form.type !== profile.proxy.type
    || form.host.trim() !== profile.proxy.host
    || form.port !== profile.proxy.port
    || (form.username ?? '') !== (profile.proxy.username ?? '')
    || form.proxyOnly !== profile.proxy.proxyOnly
    || (form.bypassList ?? '') !== (profile.proxy.bypassList ?? '')
    || !!form.password || clearPassword;

  const save = async () => {
    if (busy) return;
    const invalid = validate();
    setError(invalid); setMessage('');
    if (invalid) return;
    setBusy(true);
    try {
      // Main semantics: password undefined = keep stored, '' = clear, string = replace.
      // Sending '' for an untouched field would silently delete the saved password.
      const payload: ProxyConfig = {
        ...form, host: form.host.trim(), username: form.username?.trim() || undefined,
        password: clearPassword ? '' : (form.password ? form.password : undefined),
      };
      const r = await window.veil.setProxy(profile.id, payload);
      if (r.ok) { setMessage(r.message || 'Proxy settings saved and applied.'); setClearPassword(false); patch({ password: '' }); }
      else setError(r.message || 'Proxy settings could not be applied.');
    } catch (e) { setError(errMsg(e, 'Saving proxy settings failed.')); }
    finally { setBusy(false); }
  };
  const test = async () => {
    if (busy) return;
    if (dirty) { setError('You have unsaved changes — Save & apply first, then test the saved settings.'); return; }
    setBusy(true); setError(''); setMessage('Testing connection…');
    try {
      const r = await window.veil.testProxy(profile.id);
      if (r.ok) setMessage(r.message || 'Proxy connection succeeded.');
      else { setMessage(''); setError(r.message || 'Proxy connection failed.'); }
    } catch (e) { setMessage(''); setError(errMsg(e, 'Proxy test failed.')); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <PanelHeader title="Proxy Manager"
        badge={status ? (status.ok === null ? 'Not checked' : status.ok ? 'Connected' : 'Failed') : 'Not checked'}
        subtitle={<>Proxy for <strong>{profile.name}</strong> only — other profiles keep their own settings. Credentials are encrypted with the operating system’s secure storage and are never shown again.</>} />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{message}</Notice>
      <Section title="Connection">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <label>Type
            <select className="select" style={{ display: 'block', width: '100%', marginTop: 6 }} value={form.type} disabled={busy}
              onChange={(e) => patch({ type: e.target.value as ProxyType })}>
              <option value="none">None (direct)</option>
              <option value="http">HTTP</option>
              <option value="https">HTTPS</option>
              <option value="socks5">SOCKS5</option>
            </select>
          </label>
          <label>Host
            <input className="input" style={{ display: 'block', width: '100%', marginTop: 6 }}
              placeholder="proxy.example.com" value={form.host} disabled={form.type === 'none' || busy}
              onChange={(e) => patch({ host: e.target.value })} />
          </label>
          <label>Port
            <input className="input" style={{ display: 'block', width: '100%', marginTop: 6 }} type="number"
              min={1} max={65535} placeholder="8080" disabled={form.type === 'none' || busy}
              value={form.port || ''} onChange={(e) => patch({ port: Number(e.target.value) || 0 })} />
          </label>
          <label>Username
            <input className="input" style={{ display: 'block', width: '100%', marginTop: 6 }} autoComplete="off"
              value={form.username ?? ''} disabled={form.type === 'none' || busy}
              onChange={(e) => patch({ username: e.target.value })} />
          </label>
          <label>Password
            <input className="input" style={{ display: 'block', width: '100%', marginTop: 6 }} type="password"
              autoComplete="new-password" disabled={form.type === 'none' || busy || clearPassword}
              placeholder={profile.proxy.hasPassword ? 'unchanged (leave blank to keep)' : 'Proxy password'}
              value={form.password ?? ''}
              onChange={(e) => { patch({ password: e.target.value }); if (e.target.value) setClearPassword(false); }} />
          </label>
          <label>Bypass list
            <input className="input" style={{ display: 'block', width: '100%', marginTop: 6 }}
              placeholder="<local>, *.intranet.example" value={form.bypassList ?? ''} disabled={busy}
              onChange={(e) => patch({ bypassList: e.target.value })} />
          </label>
        </div>
        {profile.proxy.hasPassword ? (
          <label className="row" style={{ gap: 8, marginTop: 12, cursor: 'pointer', alignItems: 'center' }}>
            <input type="checkbox" checked={clearPassword} disabled={busy}
              onChange={(e) => { setClearPassword(e.target.checked); if (e.target.checked) patch({ password: '' }); }} />
            <span>Remove the saved proxy password on save</span>
          </label>
        ) : null}

        <Toggle label="Proxy-only browsing (fail-closed)"
          desc="If the proxy is unreachable, Veil blocks navigation instead of silently falling back to a direct connection that would expose your real IP. DNS for proxied requests is resolved by the proxy where the protocol supports it (SOCKS5 / HTTP CONNECT)."
          checked={form.proxyOnly} disabled={busy} onChange={(v) => patch({ proxyOnly: v })} />

        <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
            {busy ? 'Working…' : 'Save & apply'}
          </button>
          <button className="btn" disabled={busy || form.type === 'none'} onClick={() => void test()}>Test connection</button>
          {dirty ? <span className="badge">Unsaved changes</span> : null}
          <span className="hint" role="status">
            {status ? `${status.message}${status.checkedAt ? ` (${fmtDate(status.checkedAt)})` : ''}` : 'Not checked yet'}
          </span>
        </div>
        <p className="hint" style={{ marginBottom: 0 }}>
          “Test connection” checks the saved settings for this profile with a real TCP / CONNECT / SOCKS5 handshake.
        </p>
      </Section>
    </div>
  );
}

/* ---------------- Downloads ---------------- */
export function DownloadsPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(''); // `${id}:${action}`
  const items = useMemo(
    () => [...state.downloads].sort((a, b) => b.startedAt - a.startedAt),
    [state.downloads],
  );
  const profileName = (id: string) => state.profiles.find((p) => p.id === id)?.name ?? id;

  const act = async (id: string, action: 'pause' | 'resume' | 'cancel' | 'open' | 'showInFolder') => {
    if (pending) return;
    setError(''); setPending(`${id}:${action}`);
    try { await window.veil.downloadAction(id, action); }
    catch (e) { setError(errMsg(e, `Download action “${action}” failed.`)); }
    finally { setPending(''); }
  };
  const btn = (id: string, action: Parameters<typeof act>[1], label: string, primary = false) => (
    <button className={primary ? 'btn btn-primary' : 'btn'} disabled={!!pending}
      onClick={() => void act(id, action)}>
      {pending === `${id}:${action}` ? 'Working…' : label}
    </button>
  );

  return (
    <div className="panel">
      <PanelHeader title="Downloads"
        subtitle={<>Downloads are tracked per profile{profile ? <>; new downloads in <strong>{profile.name}</strong> save to{' '}
          <code>{profile.downloadDir || 'your system Downloads folder'}</code></> : null}.</>} />
      <Notice kind="error">{error}</Notice>
      {items.length === 0 ? (
        <div className="card" style={{ padding: 24, textAlign: 'center', opacity: 0.85 }}>
          No downloads yet. Files you download will appear here with progress and controls.
        </div>
      ) : items.map((d) => {
        const pct = d.totalBytes > 0 ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : null;
        return (
          <div key={d.id} className="card" style={{ padding: 16, marginBottom: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <strong style={{ wordBreak: 'break-all' }}>{d.filename}</strong>
              <span className="badge">{d.state}</span>
              <span className="badge">{profileName(d.profileId)}</span>
            </div>
            <div className="hint" style={{ margin: '6px 0', wordBreak: 'break-all' }}>
              {fmtBytes(d.receivedBytes)}{d.totalBytes > 0 ? ` of ${fmtBytes(d.totalBytes)}${pct !== null ? ` (${pct}%)` : ''}` : ''} · {fmtDate(d.startedAt)}
              <br />{d.savePath || d.url}
            </div>
            <div className="progress" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}
              style={{ height: 8, borderRadius: 99, background: 'rgba(127,127,127,.25)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${pct ?? (d.state === 'completed' ? 100 : 0)}%`, background: 'currentColor', transition: 'width .25s' }} />
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              {d.state === 'progressing' && btn(d.id, 'pause', 'Pause')}
              {(d.state === 'paused' || d.state === 'interrupted') && btn(d.id, 'resume', 'Resume')}
              {(d.state === 'progressing' || d.state === 'paused') && btn(d.id, 'cancel', 'Cancel')}
              {d.state === 'completed' && btn(d.id, 'open', 'Open', true)}
              {btn(d.id, 'showInFolder', 'Show in folder')}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- History & Bookmarks ---------------- */
export function HistoryPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const items = state.history.filter((h) => h.profileId === profile?.id)
    .sort((a, b) => b.visitedAt - a.visitedAt);

  const open = async (url: string) => {
    setError('');
    try { await window.veil.newTab(profile?.id, url); }
    catch (e) { setError(errMsg(e, 'Could not open that page.')); }
  };
  const doClear = async () => {
    if (!profile || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await window.veil.clearHistory(profile.id);
      setNotice(`History cleared for “${profile.name}”.`); setConfirmClear(false);
    } catch (e) { setError(errMsg(e, 'Clearing history failed.')); setConfirmClear(false); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <PanelHeader title="History" badge={`${items.length} entries`}
        subtitle={<>History for <strong>{profile?.name ?? '—'}</strong> only; other profiles cannot see it.</>} />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{notice}</Notice>
      <div className="row" style={{ marginBottom: 14 }}>
        <button className="btn btn-danger" disabled={!profile || items.length === 0 || busy}
          onClick={() => setConfirmClear(true)}>Clear history</button>
      </div>
      {items.length === 0 ? (
        <div className="card" style={{ padding: 24, textAlign: 'center', opacity: 0.85 }}>No history in this profile yet.</div>
      ) : (
        <div className="card" style={{ padding: 8 }}>
          {items.map((h) => (
            <button key={h.id} type="button" className="row"
              style={{ width: '100%', textAlign: 'left', gap: 12, padding: '10px 12px', background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}
              onClick={() => void open(h.url)}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.title || h.url}</span>
                <span className="hint" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.url}</span>
              </span>
              <span className="hint" style={{ flex: '0 0 auto' }}>{fmtDate(h.visitedAt)}</span>
            </button>
          ))}
        </div>
      )}
      <ConfirmDialog open={confirmClear} title="Clear history?"
        message={`Clear all history for “${profile?.name ?? ''}”? This cannot be undone.`}
        confirmLabel="Clear history" pending={busy}
        onCancel={() => setConfirmClear(false)} onConfirm={() => void doClear()} />
    </div>
  );
}

export function BookmarksPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  const items = state.bookmarks.filter((b) => b.profileId === profile?.id)
    .sort((a, b) => b.createdAt - a.createdAt);

  const run = async (key: string, fn: () => Promise<void>, fallback: string) => {
    if (pending) return;
    setError(''); setPending(key);
    try { await fn(); }
    catch (e) { setError(errMsg(e, fallback)); }
    finally { setPending(''); }
  };

  return (
    <div className="panel">
      <PanelHeader title="Bookmarks" badge={`${items.length} saved`}
        subtitle={<>Bookmarks for <strong>{profile?.name ?? '—'}</strong> only. Use the star in the toolbar to add the current page.</>} />
      <Notice kind="error">{error}</Notice>
      {items.length === 0 ? (
        <div className="card" style={{ padding: 24, textAlign: 'center', opacity: 0.85 }}>No bookmarks in this profile yet.</div>
      ) : items.map((b) => (
        <div key={b.id} className="card row" style={{ gap: 12, alignItems: 'center', padding: 14, marginBottom: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.title || b.url}</div>
            <div className="hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.url} · {fmtDate(b.createdAt)}</div>
          </div>
          <button className="btn btn-primary" disabled={!!pending}
            onClick={() => void run(`open:${b.id}`, () => window.veil.newTab(profile?.id, b.url), 'Could not open that bookmark.')}>
            {pending === `open:${b.id}` ? 'Opening…' : 'Open'}
          </button>
          <button className="btn btn-danger" disabled={!!pending}
            onClick={() => void run(`remove:${b.id}`, () => window.veil.removeBookmark(b.id), 'Could not remove that bookmark.')}>
            {pending === `remove:${b.id}` ? 'Removing…' : 'Remove'}
          </button>
        </div>
      ))}
    </div>
  );
}

/* ---------------- Settings ---------------- */
export function SettingsPanel({ state }: Props) {
  const profile = activeProfile(state);
  const [dir, setDir] = useState(profile?.downloadDir ?? '');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  const profileId = profile?.id;
  useEffect(() => {
    const p = state.profiles.find((x) => x.id === profileId);
    setDir(p?.downloadDir ?? ''); setMessage(''); setError('');
  }, [profileId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key: string, fn: () => Promise<void>, fallback: string) => {
    if (pending) return;
    setError(''); setPending(key);
    try { await fn(); }
    catch (e) { setError(errMsg(e, fallback)); }
    finally { setPending(''); }
  };

  const saveDir = async () => {
    if (!profile || pending) return;
    const value = dir.trim();
    // Empty = system default. Otherwise require an absolute path so downloads
    // don't land in an unpredictable relative folder.
    if (value && !/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(value)) {
      setError('Enter an absolute folder path (e.g. C:\\Users\\You\\Downloads\\Work), or leave it empty for the system default.');
      return;
    }
    setError(''); setMessage(''); setPending('dir');
    try {
      const r = await window.veil.updateProfile(profile.id, { downloadDir: value || undefined });
      if (r.ok) setMessage('Download folder saved for this profile.');
      else setError(r.error ?? 'Could not save download folder.');
    } catch (e) { setError(errMsg(e, 'Could not save download folder.')); }
    finally { setPending(''); }
  };

  return (
    <div className="panel">
      <PanelHeader title="Settings" subtitle="Appearance, windows and per-profile download folders." />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{message}</Notice>
      <Section title="Appearance">
        <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600 }}>Theme</span>
          <button className="btn" aria-pressed={state.theme === 'dark'} disabled={!!pending}
            onClick={() => void run('theme', () => window.veil.setTheme('dark'), 'Could not change theme.')}>Dark</button>
          <button className="btn" aria-pressed={state.theme === 'light'} disabled={!!pending}
            onClick={() => void run('theme', () => window.veil.setTheme('light'), 'Could not change theme.')}>Light</button>
          <span className="badge">Current: {state.theme}</span>
        </div>
      </Section>
      <Section title="Windows">
        <button className="btn" disabled={!!pending}
          onClick={() => void run('window', () => window.veil.newWindow(), 'Could not open a new window.')}>
          {pending === 'window' ? 'Opening…' : 'Open new window'}
        </button>
        <p className="hint" style={{ marginBottom: 0 }}>New windows share the same profiles and isolation; each window manages its own tabs.</p>
      </Section>
      <Section title={`Downloads — ${profile?.name ?? 'active profile'}`}>
        <p style={{ marginTop: 0, opacity: 0.8 }}>
          Current folder: <code>{profile?.downloadDir || 'System Downloads folder (default)'}</code>
        </p>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <input className="input" style={{ flex: '1 1 320px' }} value={dir} disabled={!!pending}
            placeholder="Absolute folder path, e.g. C:\Users\You\Downloads\Work (empty = system default)"
            aria-label="Download folder for active profile" onChange={(e) => setDir(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void saveDir(); }} />
          <button className="btn btn-primary" disabled={!profile || !!pending} onClick={() => void saveDir()}>
            {pending === 'dir' ? 'Saving…' : 'Save folder'}
          </button>
        </div>
      </Section>
      <Section title="Keyboard shortcuts">
        <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
          <li><kbd>Ctrl+T</kbd> new tab · <kbd>Ctrl+W</kbd> close tab · <kbd>Ctrl+L</kbd> address bar</li>
          <li><kbd>Ctrl+R</kbd> reload · <kbd>Alt+←/→</kbd> back / forward · <kbd>Ctrl+N</kbd> new window</li>
          <li><kbd>Ctrl+D</kbd> bookmark current page</li>
        </ul>
      </Section>
    </div>
  );
}

/* ---------------- Diagnostics ---------------- */
export function DiagnosticsPanel({ state }: Props) {
  const profile = activeProfile(state);
  const status = profile ? state.proxyStatus[profile.id] : undefined;
  const priv = profile?.privacy;
  const on = (v?: boolean) => (v ? 'On' : 'Off');
  const rows: [string, string][] = [
    ['App version', state.versions.app],
    ['Engine', 'Chromium (via Electron)'],
    ['Electron', state.versions.electron],
    ['Chromium', state.versions.chrome],
    ['Node.js', state.versions.node],
    ['Theme', state.theme],
    ['Entitlement', `${state.entitlement.tier} — up to ${state.entitlement.maxProfiles} profiles${state.entitlement.email ? ` · ${state.entitlement.email}` : ''}${state.entitlement.expiresAt ? ` · expires ${fmtDate(state.entitlement.expiresAt)}` : ''}`],
    ['Active profile', profile ? `${profile.name} (${profile.id})` : '—'],
    ['Active partition', profile ? `persist:veil-${profile.id}` : '—'],
    ['Proxy (active profile)', profile
      ? `${profile.proxy.type === 'none' ? 'Direct (no proxy)' : `${profile.proxy.type}://${profile.proxy.host}:${profile.proxy.port}`}${profile.proxy.proxyOnly ? ' · proxy-only (fail-closed)' : ''}`
      : '—'],
    ['Proxy status', status ? `${status.ok === null ? 'Not checked' : status.ok ? 'OK' : 'Failed'} — ${status.message}` : 'Not checked yet'],
    ['Trackers blocked (active profile, this session)', String(profile ? (state.blockedTrackers[profile.id] ?? 0) : 0)],
  ];
  return (
    <div className="panel">
      <PanelHeader title="Security Diagnostics"
        subtitle="Runtime versions, isolation partitions and the active profile’s privacy posture — reported as-is, nothing rounded up." />
      <Section title="Runtime">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <td style={{ padding: '8px 12px 8px 0', fontWeight: 600, verticalAlign: 'top', width: '42%' }}>{k}</td>
                <td style={{ padding: '8px 0', wordBreak: 'break-all' }}>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Profile isolation partitions">
        {state.profiles.map((p) => (
          <div key={p.id} className="row" style={{ justifyContent: 'space-between', gap: 12, padding: '6px 0', flexWrap: 'wrap' }}>
            <span><span aria-hidden style={{ color: p.color }}>{p.icon}</span> {p.name}</span>
            <code>persist:veil-{p.id}</code>
          </div>
        ))}
        <p className="hint" style={{ marginBottom: 0 }}>
          Each partition is a separate on-disk Chromium storage area: cookies, cache, localStorage and
          IndexedDB do not leak between profiles.
        </p>
      </Section>
      {priv ? (
        <Section title={`Privacy summary — ${profile?.name}`}>
          <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.9 }}>
            <li>Canvas protection: {on(priv.canvasProtection)} · WebGL masking: {on(priv.webglProtection)} · WebRTC protection: {on(priv.webrtcProtection)}</li>
            <li>Third-party cookies blocked: {on(priv.blockThirdPartyCookies)} · Tracking protection: {on(priv.trackingProtection)} · Do Not Track: {on(priv.doNotTrack)}</li>
            <li>JavaScript: {priv.javascriptEnabled ? 'Enabled' : 'Disabled (new tabs)'} · HTTPS-only: {on(priv.httpsOnly)}</li>
            <li>Secure DNS: {priv.secureDns}{priv.secureDns === 'secure' && priv.secureDnsServer ? ` (${priv.secureDnsServer})` : ''}</li>
            <li>User-Agent: {priv.userAgent || 'Default Chromium'}</li>
          </ul>
          <p className="hint" style={{ marginBottom: 0 }}>
            Honest notes: the WebRTC IP-handling policy and Secure DNS (DoH) mode are applied at browser
            startup, so changes to those two settings take full effect after restarting Veil. Certificate
            errors are never bypassed.
          </p>
        </Section>
      ) : null}
    </div>
  );
}

/* ---------------- Premium ---------------- */
export function PremiumPanel({ state }: Props) {
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const e = state.entitlement;

  const activate = async () => {
    if (busy) return;
    if (!key.trim()) { setError('Paste a license key first.'); setMessage(''); return; }
    setBusy(true); setMessage(''); setError('');
    try {
      const r = await window.veil.activateLicense(key.trim());
      if (r.valid && r.tier === 'premium') {
        setMessage(`Premium activated${r.email ? ` for ${r.email}` : ''}${r.expiresAt ? ` until ${fmtDate(r.expiresAt)}` : ''}. You can now create up to ${r.maxProfiles} profiles.`);
        setKey('');
      } else {
        setError(`License not accepted${r.reason ? `: ${r.reason}` : '.'}`);
      }
    } catch (err) { setError(errMsg(err, 'License activation failed.')); }
    finally { setBusy(false); }
  };

  const compare: [string, string, string][] = [
    ['Browser profiles', 'Up to 2', 'Up to 10'],
    ['Profile isolation (cookies/cache/storage)', 'Yes', 'Yes'],
    ['Privacy Control Center', 'Essential controls', 'All controls'],
    ['Per-profile proxy + fail-closed mode', 'Yes', 'Yes'],
    ['Advanced profile management & customization', '—', 'Yes'],
  ];

  return (
    <div className="panel">
      <PanelHeader title="Premium" badge={`${e.tier} plan`}
        subtitle={<>{state.profiles.length} of {e.maxProfiles} profiles in use.
          {e.email ? <> Licensed to {e.email}.</> : null}
          {e.expiresAt ? <> Expires {fmtDate(e.expiresAt)}.</> : null}</>} />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{message}</Notice>
      <Section title="Free vs Premium">
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', padding: '8px 12px 8px 0' }}>Feature</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Free</th>
              <th style={{ textAlign: 'left', padding: 8 }}>Premium</th>
            </tr>
          </thead>
          <tbody>
            {compare.map(([f, free, premium]) => (
              <tr key={f}>
                <td style={{ padding: '8px 12px 8px 0', fontWeight: 600 }}>{f}</td>
                <td style={{ padding: 8 }}>{free}</td>
                <td style={{ padding: 8 }}>{premium}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Activate a license">
        <p style={{ marginTop: 0, opacity: 0.85 }}>
          Licenses are cryptographically signed (Ed25519) and verified locally against Veil’s public key —
          there is no editable “premium” flag. Licenses are issued by the Veil licensing server, which is
          not yet public, so there is no purchase button here yet. If you already have a license key, paste it below.
        </p>
        <textarea className="input" rows={4} value={key} placeholder="Paste your Veil license key"
          aria-label="License key" disabled={busy}
          style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
          onChange={(ev) => setKey(ev.target.value)} />
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn btn-primary" disabled={busy || !key.trim()} onClick={() => void activate()}>
            {busy ? 'Activating…' : 'Activate license'}
          </button>
        </div>
      </Section>
    </div>
  );
}

/* ---------------- About ---------------- */
export function AboutPanel({ state }: Props) {
  return (
    <div className="panel">
      <PanelHeader title="About Veil Browser" subtitle="One browser. Multiple profiles. More control." />
      <div className="card" style={{ padding: 24, marginBottom: 16 }}>
        <div style={{ fontSize: 28, fontWeight: 800, letterSpacing: -0.5 }}>Veil Browser</div>
        <p style={{ fontSize: 16, opacity: 0.85, margin: '8px 0' }}>One browser. Multiple profiles. More control.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="badge">Version {state.versions.app}</span>
          <span className="badge">Engine: Chromium {state.versions.chrome}</span>
          <span className="badge">Electron {state.versions.electron}</span>
          <span className="badge">{state.entitlement.tier} plan</span>
        </div>
      </div>
      <Section title="What Veil is">
        <p style={{ marginTop: 0, lineHeight: 1.7 }}>
          A privacy-focused desktop browser for Windows 10/11 (with Linux and macOS builds from the same
          codebase). Every profile is a genuinely isolated Chromium session — separate cookies, cache,
          site storage, history, bookmarks, downloads, privacy settings and proxy — so work, personal and
          testing identities never bleed into each other.
        </p>
      </Section>
      <Section title="About the engine — honestly">
        <p style={{ marginTop: 0, lineHeight: 1.7, marginBottom: 0 }}>
          Veil runs on Chromium only. We investigated a dual Chromium + Mozilla Gecko design and did not
          ship a fake engine selector: GeckoView is Android-only, Mozilla removed the desktop embedding
          APIs (XULRunner) years ago, and embedding Gecko in a desktop app is not practically feasible
          today — shipping a forked Firefox would be a different product. If that ever changes, a real
          second engine would be added rather than a label.
        </p>
      </Section>
      <Section title="Privacy promise">
        <p style={{ marginTop: 0, lineHeight: 1.7, marginBottom: 0 }}>
          Your browsing data stays on your device, partitioned per profile. Proxy credentials are encrypted
          with your operating system’s secure storage, certificate errors are never bypassed, and
          proxy-only mode fails closed instead of leaking a direct connection.
        </p>
      </Section>
    </div>
  );
}
