import React, { useEffect, useMemo, useState } from 'react';
import type { AppState, FingerprintConfig, PrivacyConfig, Profile, ProxyConfig, ProxyType } from '../shared/types';
import { defaultFingerprintConfig } from '../shared/types';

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

/* ---------------- Profiles (AdsPower-style manager, v0.3) ---------------- */

// Fingerprint presets mirrored from src/core/fingerprint.ts PRESETS.
// Renderer tsconfig only includes src/renderer + src/shared, so importing
// core/ here is avoided; keep names/values in sync with core presets.
type FpPreset = { id: string; name: string; config: Omit<FingerprintConfig, 'seed'> };
const FP_CHROME = '138.0.0.0';
const fpBase = (p: Partial<Omit<FingerprintConfig, 'seed'>>): Omit<FingerprintConfig, 'seed'> => ({
  userAgent: '', platform: 'Win32', language: 'en-US', languages: ['en-US', 'en'],
  timezone: 'America/New_York', screenWidth: 1920, screenHeight: 1080,
  hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0,
  canvasNoise: true, webglVendor: '', webglRenderer: '', audioNoise: true, ...p,
});
const WIN_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FP_CHROME} Safari/537.36`;
const MAC_UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FP_CHROME} Safari/537.36`;
const LIN_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FP_CHROME} Safari/537.36`;
const FP_PRESETS: FpPreset[] = [
  { id: 'win11-intel-uhd', name: 'Windows 11 · Intel UHD Graphics', config: fpBase({ userAgent: WIN_UA, webglVendor: 'Google Inc. (Intel)', webglRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)' }) },
  { id: 'win10-nvidia-rtx3060', name: 'Windows 10 · NVIDIA RTX 3060', config: fpBase({ userAgent: WIN_UA, webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)', screenWidth: 2560, screenHeight: 1440, hardwareConcurrency: 12, deviceMemory: 16 }) },
  { id: 'win11-amd-radeon', name: 'Windows 11 · AMD Radeon', config: fpBase({ userAgent: WIN_UA, webglVendor: 'Google Inc. (AMD)', webglRenderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)', hardwareConcurrency: 16, deviceMemory: 16 }) },
  { id: 'win11-laptop-1366', name: 'Windows 11 Laptop · 1366×768', config: fpBase({ userAgent: WIN_UA, webglVendor: 'Google Inc. (Intel)', webglRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)', screenWidth: 1366, screenHeight: 768, hardwareConcurrency: 4, deviceMemory: 4 }) },
  { id: 'mac-m1', name: 'macOS · Apple M1', config: fpBase({ userAgent: MAC_UA, platform: 'MacIntel', webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)', screenWidth: 1440, screenHeight: 900 }) },
  { id: 'mac-m2-pro', name: 'macOS · Apple M2 Pro', config: fpBase({ userAgent: MAC_UA, platform: 'MacIntel', webglVendor: 'Google Inc. (Apple)', webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', screenWidth: 1512, screenHeight: 982, hardwareConcurrency: 12, deviceMemory: 16 }) },
  { id: 'linux-ubuntu-intel', name: 'Linux · Ubuntu · Intel', config: fpBase({ userAgent: LIN_UA, platform: 'Linux x86_64', webglVendor: 'Google Inc. (Intel)', webglRenderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)' }) },
  { id: 'linux-nvidia', name: 'Linux · NVIDIA', config: fpBase({ userAgent: LIN_UA, platform: 'Linux x86_64', webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650/PCIe/SSE2, OpenGL 4.5.0)', hardwareConcurrency: 6 }) },
];

function Modal({ title, onCancel, children, wide }: {
  title: string; onCancel: () => void; children: React.ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="modal-backdrop" role="presentation"
      style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', background: 'rgba(4,6,12,.62)', backdropFilter: 'blur(3px)', padding: 20 }}
      onClick={onCancel}>
      <div className="modal pm-modal" role="dialog" aria-modal="true" aria-label={title}
        style={{ width: wide ? 'min(760px,100%)' : 'min(520px,100%)' }}
        onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 17 }}>{title}</h3>
          <button className="btn btn-ghost btn-sm" aria-label="Close dialog" onClick={onCancel}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

const proxySummary = (p: Profile): string =>
  p.proxy.type === 'none' ? 'Direct' : `${p.proxy.type}://${p.proxy.host}:${p.proxy.port}${p.proxy.proxyOnly ? ' · fail-closed' : ''}`;

const fpSummary = (p: Profile): string => {
  const f = p.fingerprint;
  if (!f) return 'Default fingerprint';
  return `${f.platform} · ${f.screenWidth}×${f.screenHeight} · ${f.timezone}`;
};

export function ProfilesPanel({ state }: Props) {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(ICONS[0]);
  const [color, setColor] = useState(COLORS[0]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState('');
  const [toDelete, setToDelete] = useState<Profile | null>(null);
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('__all');
  const [batchOpen, setBatchOpen] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [importing, setImporting] = useState<Profile | null>(null);
  const limit = state.entitlement.maxProfiles;
  const atLimit = state.profiles.length >= limit;
  const groups = useMemo(
    () => [...new Set(state.profiles.map((p) => p.group?.trim() || 'Default'))].sort(),
    [state.profiles],
  );
  const visible = state.profiles.filter((p) => {
    const g = p.group?.trim() || 'Default';
    if (groupFilter !== '__all' && g !== groupFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return [p.name, g, ...(p.tags ?? []), p.notes ?? '']
      .some((s) => s.toLowerCase().includes(q));
  });

  const run = async (key: string, fn: () => Promise<void>) => {
    if (pending) return;
    setError(''); setNotice(''); setPending(key);
    try { await fn(); }
    catch (e) { setError(errMsg(e, 'Action failed.')); }
    finally { setPending(''); }
  };

  const create = () => run('create', async () => {
    const trimmed = name.trim();
    if (!trimmed) { setError('Enter a profile name first.'); return; }
    if (trimmed.length > 40) { setError('Profile name must be 40 characters or fewer.'); return; }
    if (atLimit) { setError(`Profile limit reached (${limit} on the ${state.entitlement.tier} plan).`); return; }
    const r = await window.veil.createProfile(trimmed, icon, color);
    if (!r.ok) setError(r.error ?? `Profile limit reached (${limit} on the ${state.entitlement.tier} plan).`);
    else { setName(''); setNotice(`Profile “${trimmed}” created with its own isolated storage partition.`); }
  });

  const open = (p: Profile) => run(`open:${p.id}`, async () => {
    await window.veil.selectProfile(p.id);
    await window.veil.newTab(p.id, p.startupUrl?.trim() || undefined);
    setNotice(`Opened “${p.name}”${p.startupUrl ? ` at ${p.startupUrl}` : ''}.`);
  });

  const duplicate = (p: Profile) => run(`dup:${p.id}`, async () => {
    const r = await window.veil.duplicateProfile(p.id);
    if (!r.ok) setError(r.error ?? (atLimit
      ? `Profile limit reached (${limit} on the ${state.entitlement.tier} plan) — Premium allows up to 10.`
      : 'Duplicate failed.'));
    else setNotice(`Duplicated “${p.name}” (settings copied, cookies/logins are not).`);
  });

  const exportCookies = (p: Profile) => run(`export:${p.id}`, async () => {
    const r = await window.veil.exportCookies(p.id);
    if (!r.ok || r.json === undefined) { setError(r.error ?? 'Cookie export failed.'); return; }
    const blob = new Blob([r.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `veil-cookies-${p.name.replace(/[^\w-]+/g, '_')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setNotice(`Cookies for “${p.name}” exported — this file contains live session cookies, keep it private.`);
  });

  const doDelete = async () => {
    if (!toDelete) return;
    const p = toDelete;
    await run(`delete:${p.id}`, async () => {
      const r = await window.veil.deleteProfile(p.id);
      if (!r.ok) setError(r.error ?? 'Delete failed.');
      else setNotice(`Profile “${p.name}” and its isolated data were deleted.`);
    });
    setToDelete(null);
  };

  return (
    <div className="panel">
      <PanelHeader title="Profile Manager"
        badge={`${state.profiles.length} / ${limit} · ${state.entitlement.tier}`}
        subtitle="AdsPower-style manager: every profile has genuinely isolated cookies, cache, storage, history, proxy and fingerprint settings (separate Chromium storage partition)." />
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{notice}</Notice>

      <div className="pm-toolbar">
        <input className="input" type="search" placeholder="Search name, group, tag or notes…"
          aria-label="Search profiles" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select" aria-label="Filter by group" value={groupFilter}
          onChange={(e) => setGroupFilter(e.target.value)}>
          <option value="__all">All groups</option>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <button className="btn" disabled={atLimit || !!pending}
          title={atLimit ? `Profile limit reached (${limit} on the ${state.entitlement.tier} plan)` : 'Create many profiles at once'}
          onClick={() => setBatchOpen(true)}>Batch create</button>
        <span className="hint">{visible.length} of {state.profiles.length} shown</span>
      </div>

      <Section title="Profiles">
        {visible.length === 0 ? (
          <p className="hint" style={{ margin: 0 }}>No profiles match the current search / group filter.</p>
        ) : (
          <div className="pm-table-wrap">
            <div className="pm-table" role="table" aria-label="Profiles">
              <div className="pm-row pm-head" role="row">
                <span>Profile</span><span>Group / Tags</span><span>Proxy</span>
                <span>Fingerprint</span><span>Last opened</span><span>Actions</span>
              </div>
              {visible.map((p) => {
                const isActive = p.id === state.activeProfileId;
                const busy = !!pending;
                return (
                  <div key={p.id} className={`pm-row${isActive ? ' pm-row-active' : ''}`} role="row">
                    <span className="pm-profile">
                      <span aria-hidden className="pm-avatar" style={{ background: p.color }}>{p.icon}</span>
                      <span style={{ minWidth: 0 }}>
                        <strong className="truncate" style={{ display: 'block' }}>{p.name}</strong>
                        <span className="hint">
                          {isActive ? 'Active · ' : ''}created {fmtDate(p.createdAt)}
                          {p.notes ? ` · ${p.notes}` : ''}
                        </span>
                      </span>
                    </span>
                    <span>
                      <span className="badge badge-accent">{p.group?.trim() || 'Default'}</span>
                      {(p.tags ?? []).map((t) => <span key={t} className="badge" style={{ marginLeft: 4 }}>{t}</span>)}
                    </span>
                    <span className="hint" title={proxySummary(p)}>{proxySummary(p)}</span>
                    <span className="hint" title={fpSummary(p)}>{fpSummary(p)}</span>
                    <span className="hint">{p.lastOpenedAt ? fmtDate(p.lastOpenedAt) : 'Never'}</span>
                    <span className="pm-actions">
                      <button className="btn btn-primary btn-sm" disabled={busy}
                        onClick={() => void open(p)}>
                        {pending === `open:${p.id}` ? 'Opening…' : 'Open'}
                      </button>
                      <button className="btn btn-sm" disabled={busy} onClick={() => setEditing(p)}>Edit</button>
                      <button className="btn btn-sm" disabled={busy}
                        title={atLimit ? `Profile limit reached (${limit} on the ${state.entitlement.tier} plan)` : 'Copy settings into a new profile'}
                        onClick={() => void duplicate(p)}>
                        {pending === `dup:${p.id}` ? 'Copying…' : 'Duplicate'}
                      </button>
                      <button className="btn btn-sm" disabled={busy}
                        title="Download this profile's cookies as JSON"
                        onClick={() => void exportCookies(p)}>
                        {pending === `export:${p.id}` ? 'Exporting…' : 'Export cookies'}
                      </button>
                      <button className="btn btn-sm" disabled={busy}
                        title="Import cookies from a JSON file or pasted text"
                        onClick={() => setImporting(p)}>Import cookies</button>
                      <button className="btn btn-danger btn-sm"
                        disabled={state.profiles.length <= 1 || busy}
                        title={state.profiles.length <= 1 ? 'You need at least one profile' : 'Delete profile and its data'}
                        onClick={() => setToDelete(p)}>Delete</button>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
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
        <p className="hint" style={{ marginBottom: 0 }}>A new profile starts empty — no cookies or logins are copied from other profiles. Use Edit on a profile to set group, tags, notes, startup URL and fingerprint.</p>
      </Section>

      {batchOpen && (
        <BatchCreateDialog state={state} groups={groups}
          onCancel={() => setBatchOpen(false)}
          onDone={(msg) => { setBatchOpen(false); setNotice(msg); setError(''); }}
          onError={setError} />
      )}
      {editing && (
        <EditProfileDialog state={state} profile={state.profiles.find((p) => p.id === editing.id) ?? editing}
          groups={groups}
          onCancel={() => setEditing(null)}
          onDone={(msg) => { setEditing(null); setNotice(msg); setError(''); }} />
      )}
      {importing && (
        <ImportCookiesDialog profile={importing}
          onCancel={() => setImporting(null)}
          onDone={(msg) => { setImporting(null); setNotice(msg); setError(''); }} />
      )}
      <ConfirmDialog open={!!toDelete} title="Delete profile?"
        message={toDelete ? `Delete profile “${toDelete.name}” and its isolated cookies, cache, history and bookmarks? This cannot be undone.` : ''}
        confirmLabel="Delete profile" pending={pending.startsWith('delete:')}
        onCancel={() => setToDelete(null)} onConfirm={() => void doDelete()} />
    </div>
  );
}

function BatchCreateDialog({ state, groups, onCancel, onDone, onError }: {
  state: AppState; groups: string[];
  onCancel: () => void; onDone: (msg: string) => void; onError: (msg: string) => void;
}) {
  const remaining = Math.max(0, state.entitlement.maxProfiles - state.profiles.length);
  const [count, setCount] = useState(Math.min(5, Math.max(1, remaining)));
  const [prefix, setPrefix] = useState('Profile');
  const [group, setGroup] = useState('Default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (busy) return;
    const n = Math.floor(count);
    if (!Number.isFinite(n) || n < 1) { setError('Count must be at least 1.'); return; }
    if (!prefix.trim()) { setError('Enter a name prefix (profiles will be named “Prefix 1”, “Prefix 2”, …).'); return; }
    if (n > remaining) {
      setError(`Only ${remaining} profile slot${remaining === 1 ? '' : 's'} left on the ${state.entitlement.tier} plan ` +
        `(limit ${state.entitlement.maxProfiles}).${state.entitlement.tier === 'free' ? ' Premium raises the limit to 10.' : ''}`);
      return;
    }
    setBusy(true); setError('');
    try {
      const r = await window.veil.batchCreateProfiles(n, prefix.trim(), group.trim() || undefined);
      if (!r.ok) {
        const msg = r.error ?? 'Batch create failed.';
        setError(msg); onError(msg);
      } else {
        onDone(`Created ${r.created ?? n} profile${(r.created ?? n) === 1 ? '' : 's'} in group “${group.trim() || 'Default'}”.`);
      }
    } catch (e) { setError(errMsg(e, 'Batch create failed.')); }
    finally { setBusy(false); }
  };

  return (
    <Modal title="Batch create profiles" onCancel={onCancel}>
      <Notice kind="error">{error}</Notice>
      <div className="form-grid">
        <Field label="How many" hint={`${remaining} slot${remaining === 1 ? '' : 's'} left (${state.profiles.length}/${state.entitlement.maxProfiles} used, ${state.entitlement.tier} plan)`}>
          <input className="input" type="number" min={1} max={Math.max(1, remaining)} value={count}
            disabled={busy} onChange={(e) => setCount(Number(e.target.value))} />
        </Field>
        <Field label="Name prefix" hint="Profiles are named “Prefix 1”, “Prefix 2”, …">
          <input className="input" value={prefix} maxLength={32} disabled={busy} autoFocus
            onChange={(e) => setPrefix(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} />
        </Field>
        <Field label="Group">
          <input className="input" value={group} maxLength={40} disabled={busy}
            list="veil-batch-groups" onChange={(e) => setGroup(e.target.value)} />
          <datalist id="veil-batch-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
        </Field>
      </div>
      <div className="modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
        <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || remaining < 1} onClick={() => void submit()}>
          {busy ? 'Creating…' : `Create ${Math.max(1, Math.floor(count) || 1)} profiles`}
        </button>
      </div>
    </Modal>
  );
}

function ImportCookiesDialog({ profile, onCancel, onDone }: {
  profile: Profile; onCancel: () => void; onDone: (msg: string) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try { setText(await file.text()); setError(''); }
    catch { setError('Could not read that file — paste the JSON instead.'); }
  };
  const submit = async () => {
    if (busy) return;
    const json = text.trim();
    if (!json) { setError('Choose a cookie JSON file or paste cookie JSON first.'); return; }
    try { JSON.parse(json); }
    catch { setError('That is not valid JSON — export cookies from a profile first, then import that file.'); return; }
    setBusy(true); setError('');
    try {
      const r = await window.veil.importCookies(profile.id, json);
      if (!r.ok) setError(r.error ?? 'Cookie import failed.');
      else onDone(`Imported ${r.imported ?? 0} cookie${r.imported === 1 ? '' : 's'} into “${profile.name}”. Reload the site to use the session.`);
    } catch (e) { setError(errMsg(e, 'Cookie import failed.')); }
    finally { setBusy(false); }
  };

  return (
    <Modal title={`Import cookies — ${profile.name}`} onCancel={onCancel} wide>
      <Notice kind="error">{error}</Notice>
      <p className="hint" style={{ marginTop: 0 }}>
        Importing cookies can sign this profile into accounts. Only import files you exported yourself
        or fully trust — a cookie file is effectively a login.
      </p>
      <Field label="Cookie JSON file">
        <input className="input" type="file" accept=".json,application/json" disabled={busy}
          onChange={(e) => void onFile(e.target.files?.[0])} />
      </Field>
      <Field label="…or paste cookie JSON">
        <textarea className="input textarea" rows={8} value={text} disabled={busy}
          placeholder="[{&quot;name&quot;:&quot;session&quot;,&quot;value&quot;:&quot;…&quot;,&quot;domain&quot;:&quot;.example.com&quot;,&quot;path&quot;:&quot;/&quot;}]"
          onChange={(e) => setText(e.target.value)} />
      </Field>
      <div className="modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
        <button className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void submit()}>
          {busy ? 'Importing…' : 'Import cookies'}
        </button>
      </div>
    </Modal>
  );
}

function EditProfileDialog({ state, profile, groups, onCancel, onDone }: {
  state: AppState; profile: Profile; groups: string[];
  onCancel: () => void; onDone: (msg: string) => void;
}) {
  const [name, setName] = useState(profile.name);
  const [icon, setIcon] = useState(profile.icon);
  const [color, setColor] = useState(profile.color);
  const [group, setGroup] = useState(profile.group ?? 'Default');
  const [tags, setTags] = useState((profile.tags ?? []).join(', '));
  const [notes, setNotes] = useState(profile.notes ?? '');
  const [startupUrl, setStartupUrl] = useState(profile.startupUrl ?? '');
  const [fp, setFp] = useState<FingerprintConfig>(
    () => profile.fingerprint ?? defaultFingerprintConfig(profile.id));
  const [presetId, setPresetId] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [regenPending, setRegenPending] = useState(false);
  void state;

  // After regenerateFingerprint, main pushes fresh state; adopt the new config.
  const liveSeed = profile.fingerprint?.seed;
  useEffect(() => {
    if (regenPending && profile.fingerprint && profile.fingerprint.seed !== fp.seed) {
      setFp(profile.fingerprint);
      setRegenPending(false);
      setPresetId('');
    }
  }, [regenPending, profile.fingerprint, liveSeed]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchFp = (p: Partial<FingerprintConfig>) => { setFp((f) => ({ ...f, ...p })); setPresetId(''); };
  const num = (v: string, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };

  const regenerate = async () => {
    if (busy) return;
    setBusy('regen'); setError(''); setRegenPending(true);
    try {
      await window.veil.regenerateFingerprint(profile.id);
      // If state push is slow, the effect above adopts it when it arrives;
      // clear the spinner now either way.
      window.setTimeout(() => setRegenPending(false), 4000);
    } catch (e) { setError(errMsg(e, 'Could not regenerate the fingerprint.')); setRegenPending(false); }
    finally { setBusy(''); }
  };

  const save = async () => {
    if (busy) return;
    const trimmed = name.trim();
    if (!trimmed) { setError('Profile name cannot be empty.'); return; }
    if (trimmed.length > 40) { setError('Profile name must be 40 characters or fewer.'); return; }
    const url = startupUrl.trim();
    if (url && !/^https?:\/\//i.test(url)) { setError('Startup URL must start with http:// or https:// (or be empty).'); return; }
    const cleanFp: FingerprintConfig = {
      ...fp,
      userAgent: fp.userAgent.trim(),
      platform: fp.platform.trim() || 'Win32',
      language: fp.language.trim() || 'en-US',
      languages: fp.languages.map((l) => l.trim()).filter(Boolean).length
        ? fp.languages.map((l) => l.trim()).filter(Boolean)
        : [fp.language.trim() || 'en-US'],
      timezone: fp.timezone.trim() || 'Asia/Dhaka',
      screenWidth: Math.min(7680, Math.max(320, Math.round(fp.screenWidth) || 1920)),
      screenHeight: Math.min(4320, Math.max(240, Math.round(fp.screenHeight) || 1080)),
      hardwareConcurrency: Math.min(64, Math.max(1, Math.round(fp.hardwareConcurrency) || 8)),
      deviceMemory: Math.min(64, Math.max(1, fp.deviceMemory || 8)),
      maxTouchPoints: Math.min(20, Math.max(0, Math.round(fp.maxTouchPoints) || 0)),
      webglVendor: fp.webglVendor.trim(),
      webglRenderer: fp.webglRenderer.trim(),
    };
    setBusy('save'); setError('');
    try {
      const r = await window.veil.updateProfile(profile.id, {
        name: trimmed, icon, color,
        group: group.trim() || 'Default',
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20),
        notes: notes.trim(),
        startupUrl: url || undefined,
        fingerprint: cleanFp,
      });
      if (!r.ok) setError(r.error ?? 'Could not save the profile.');
      else onDone(`Profile “${trimmed}” updated (group, tags, fingerprint saved).`);
    } catch (e) { setError(errMsg(e, 'Could not save the profile.')); }
    finally { setBusy(''); }
  };

  return (
    <Modal title={`Edit profile — ${profile.name}`} onCancel={onCancel} wide>
      <Notice kind="error">{error}</Notice>
      <div className="pm-scroll">
        <div className="form-grid">
          <Field label="Name">
            <input className="input" value={name} maxLength={40} autoFocus disabled={!!busy}
              onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Group">
            <input className="input" value={group} maxLength={40} disabled={!!busy}
              list="veil-edit-groups" onChange={(e) => setGroup(e.target.value)} />
            <datalist id="veil-edit-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </Field>
          <Field label="Tags" hint="Comma-separated, e.g. facebook, shop-1, bd">
            <input className="input" value={tags} disabled={!!busy} placeholder="tag1, tag2"
              onChange={(e) => setTags(e.target.value)} />
          </Field>
          <Field label="Startup URL" hint="Opened when you click Open for this profile">
            <input className="input" value={startupUrl} disabled={!!busy} placeholder="https://example.com"
              onChange={(e) => setStartupUrl(e.target.value)} />
          </Field>
        </div>
        <Field label="Notes">
          <textarea className="input textarea" rows={2} value={notes} disabled={!!busy} maxLength={500}
            placeholder="Account email hint, purpose, anything you need to remember…"
            onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', margin: '6px 0 14px' }}>
          <span className="row" style={{ gap: 6 }} aria-label="Profile icon">
            {ICONS.map((i) => (
              <button key={i} type="button" className="btn btn-sm" aria-pressed={icon === i} disabled={!!busy}
                style={{ outline: icon === i ? '2px solid currentColor' : undefined, minWidth: 34 }}
                onClick={() => setIcon(i)}>{i}</button>
            ))}
          </span>
          <span className="row" style={{ gap: 6 }} aria-label="Profile colour">
            {COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={color === c} disabled={!!busy}
                onClick={() => setColor(c)}
                style={{ width: 26, height: 26, borderRadius: '50%', background: c, cursor: 'pointer',
                  border: color === c ? '3px solid currentColor' : '1px solid rgba(127,127,127,.4)' }} />
            ))}
          </span>
        </div>

        <h4 className="pm-subhead">Fingerprint</h4>
        <p className="hint" style={{ marginTop: 0 }}>
          Honest scope: these values are applied to pages via injection and session settings.
          They make casual cross-profile correlation harder; they do not make this profile
          indistinguishable from a real separate machine.
        </p>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <Field label="Preset">
            <select className="select" value={presetId} disabled={!!busy}
              onChange={(e) => {
                const preset = FP_PRESETS.find((p) => p.id === e.target.value);
                setPresetId(e.target.value);
                if (preset) setFp((f) => ({ ...preset.config, seed: f.seed }));
              }}>
              <option value="">Custom / current values</option>
              {FP_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <button className="btn" disabled={!!busy} onClick={() => void regenerate()}>
            {busy === 'regen' || regenPending ? 'Regenerating…' : '↻ Regenerate fingerprint'}
          </button>
          <span className="hint">Seed: <code>{fp.seed}</code></span>
        </div>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <Field label="User-Agent" hint="Empty = default Chromium UA">
            <input className="input" value={fp.userAgent} disabled={!!busy}
              onChange={(e) => patchFp({ userAgent: e.target.value })} />
          </Field>
          <Field label="Platform">
            <input className="input" value={fp.platform} disabled={!!busy}
              onChange={(e) => patchFp({ platform: e.target.value })} />
          </Field>
          <Field label="Language">
            <input className="input" value={fp.language} disabled={!!busy} placeholder="en-US"
              onChange={(e) => patchFp({ language: e.target.value })} />
          </Field>
          <Field label="Languages" hint="Comma-separated">
            <input className="input" value={fp.languages.join(', ')} disabled={!!busy}
              onChange={(e) => patchFp({ languages: e.target.value.split(',') })} />
          </Field>
          <Field label="Timezone (IANA)">
            <input className="input" value={fp.timezone} disabled={!!busy} placeholder="Asia/Dhaka"
              list="veil-timezones" onChange={(e) => patchFp({ timezone: e.target.value })} />
            <datalist id="veil-timezones">
              {['Asia/Dhaka', 'Asia/Kolkata', 'Asia/Singapore', 'Europe/London', 'Europe/Berlin',
                'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
                'Australia/Sydney', 'UTC'].map((tz) => <option key={tz} value={tz} />)}
            </datalist>
          </Field>
          <Field label="Screen width">
            <input className="input" type="number" min={320} max={7680} value={fp.screenWidth} disabled={!!busy}
              onChange={(e) => patchFp({ screenWidth: num(e.target.value, fp.screenWidth) })} />
          </Field>
          <Field label="Screen height">
            <input className="input" type="number" min={240} max={4320} value={fp.screenHeight} disabled={!!busy}
              onChange={(e) => patchFp({ screenHeight: num(e.target.value, fp.screenHeight) })} />
          </Field>
          <Field label="CPU cores">
            <input className="input" type="number" min={1} max={64} value={fp.hardwareConcurrency} disabled={!!busy}
              onChange={(e) => patchFp({ hardwareConcurrency: num(e.target.value, fp.hardwareConcurrency) })} />
          </Field>
          <Field label="Device memory (GB)">
            <input className="input" type="number" min={1} max={64} step={1} value={fp.deviceMemory} disabled={!!busy}
              onChange={(e) => patchFp({ deviceMemory: num(e.target.value, fp.deviceMemory) })} />
          </Field>
          <Field label="Max touch points">
            <input className="input" type="number" min={0} max={20} value={fp.maxTouchPoints} disabled={!!busy}
              onChange={(e) => patchFp({ maxTouchPoints: num(e.target.value, fp.maxTouchPoints) })} />
          </Field>
          <Field label="WebGL vendor" hint="Empty = real GPU">
            <input className="input" value={fp.webglVendor} disabled={!!busy}
              onChange={(e) => patchFp({ webglVendor: e.target.value })} />
          </Field>
          <Field label="WebGL renderer" hint="Empty = real GPU">
            <input className="input" value={fp.webglRenderer} disabled={!!busy}
              onChange={(e) => patchFp({ webglRenderer: e.target.value })} />
          </Field>
        </div>
        <Toggle label="Canvas noise" desc="Seeded per-profile noise on canvas readback (stable within this profile)."
          checked={fp.canvasNoise} disabled={!!busy} onChange={(v) => patchFp({ canvasNoise: v })} />
        <Toggle label="Audio noise" desc="Seeded per-profile noise on AudioContext fingerprint reads."
          checked={fp.audioNoise} disabled={!!busy} onChange={(v) => patchFp({ audioNoise: v })} />
      </div>
      <div className="modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 18 }}>
        <button className="btn" disabled={!!busy} onClick={onCancel}>Cancel</button>
        <button className="btn btn-primary" disabled={!!busy} onClick={() => void save()}>
          {busy === 'save' ? 'Saving…' : 'Save profile'}
        </button>
      </div>
    </Modal>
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

function ApiServerCard({ state }: Props) {
  const api = state.apiServer ?? { enabled: false, port: 50325, token: '' };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showToken, setShowToken] = useState(false);

  const toggle = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const r = await window.veil.setApiServer(enabled);
      setNotice(r.enabled
        ? `Automation API running on http://127.0.0.1:${r.port} (this computer only).`
        : 'Automation API stopped.');
    } catch (e) { setError(errMsg(e, 'Could not change the automation API.')); }
    finally { setBusy(false); }
  };

  const copyToken = async () => {
    setError(''); setNotice('');
    try {
      await navigator.clipboard.writeText(api.token);
      setNotice('API token copied to clipboard.');
    } catch {
      setShowToken(true);
      setError('Clipboard unavailable — token is shown below, copy it manually.');
    }
  };

  const endpoints = [
    'GET  /api/v1/status',
    'GET  /api/v1/profile/list',
    'POST /api/v1/profile/create   { "name": "Shop 1", "group": "Default" }',
    'POST /api/v1/profile/start    { "id": "<profileId>", "url": "https://example.com" }',
    'POST /api/v1/profile/stop     { "id": "<profileId>" }',
    'GET  /api/v1/profile/:id/cookies',
  ].join('\n');

  return (
    <Section title="Automation API (local)">
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{notice}</Notice>
      <Toggle label="Enable local automation API"
        desc="AdsPower-style HTTP API for scripts on this computer. Binds to 127.0.0.1 only — it is not reachable from your network or the internet. Every request needs the Bearer token below."
        checked={api.enabled} disabled={busy} onChange={(v) => void toggle(v)} />
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
        <span className={`badge ${api.enabled ? 'badge-success' : ''}`}>
          {api.enabled ? `Running · http://127.0.0.1:${api.port}` : 'Stopped'}
        </span>
        <span className="hint">Port {api.port}</span>
      </div>
      <Field label="Bearer token" hint="Treat this like a password — anyone with it can control profiles from this computer.">
        <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input className="input mono" readOnly aria-label="Automation API token"
            type={showToken ? 'text' : 'password'} value={api.token}
            placeholder="Token appears after first enable"
            style={{ flex: '1 1 300px' }}
            onFocus={(e) => e.target.select()} />
          <button className="btn" disabled={!api.token} onClick={() => setShowToken((v) => !v)}>
            {showToken ? 'Hide' : 'Show'}
          </button>
          <button className="btn" disabled={!api.token} onClick={() => void copyToken()}>Copy token</button>
        </span>
      </Field>
      <p className="hint" style={{ marginBottom: 6 }}>
        Example: <code>curl -H "Authorization: Bearer &lt;token&gt;" http://127.0.0.1:{api.port}/api/v1/profile/list</code>
      </p>
      <pre className="api-endpoints" aria-label="Automation API endpoints">{endpoints}</pre>
    </Section>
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
      <ApiServerCard state={state} />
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
