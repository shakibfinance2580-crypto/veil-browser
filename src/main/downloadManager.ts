import { Notification, shell, type DownloadItem, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DownloadState, Profile } from '../shared/types';

type DownloadAction = 'pause' | 'resume' | 'cancel' | 'open' | 'showInFolder';

interface AttachContext {
  profile: Profile;
  getDownloadDir: (profile: Profile) => string;
}

/** Return a non-colliding path inside `dir` for `filename` (path traversal stripped). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function sanitizeFilename(filename: string): string {
  // Never trust a server-supplied filename: keep only its base name.
  let base = path
    .basename(filename || 'download')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
    .replace(/[. ]+$/, ''); // Windows strips trailing dots/spaces; do it first
  if (!base || base === '.' || base === '..') base = 'download';
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;
  // Cap length (filesystems reject >255 bytes) preserving the extension.
  const ext = path.extname(base);
  if (base.length > 200) {
    const keepExt = ext.length <= 20 ? ext : '';
    base = base.slice(0, 200 - keepExt.length).replace(/[. ]+$/, '') + keepExt;
    if (!base) base = 'download';
  }
  return base;
}

export function uniqueSavePath(dir: string, filename: string): string {
  const base = sanitizeFilename(filename);
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  let candidate = path.join(dir, base);
  for (let n = 1; fs.existsSync(candidate); n++) {
    candidate = path.join(dir, `${stem} (${n})${ext}`);
  }
  return candidate;
}

export class DownloadManager {
  private readonly onChange: () => void;
  /** Live DownloadItems only; entries are removed when the download finishes. */
  private readonly items = new Map<string, DownloadItem>();
  private readonly downloads = new Map<string, DownloadState>();
  private readonly attached = new WeakSet<Session>();
  /** Latest profile/dir resolver per session, refreshed on re-attach. */
  private readonly contexts = new WeakMap<Session, AttachContext>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNotify = 0;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  /**
   * Start handling downloads on a profile session. Safe to call repeatedly
   * for the same session: the 'will-download' listener is registered once,
   * while the profile/download-dir resolver is updated to the latest values.
   */
  attach(sess: Session, profile: Profile, getDownloadDir: (profile: Profile) => string): void {
    this.contexts.set(sess, { profile, getDownloadDir });
    if (this.attached.has(sess)) return;
    this.attached.add(sess);

    sess.on('will-download', (_event, item) => {
      try {
        this.handleDownload(sess, item, profile);
      } catch {
        // Never let a download error crash the session or fall through to
        // Chromium's default save location: cancel rather than guess.
        try { item.cancel(); } catch { /* already finished */ }
      }
    });
  }

  private handleDownload(sess: Session, item: DownloadItem, profile: Profile): void {
    const ctx = this.contexts.get(sess);
    const owner = ctx?.profile ?? profile;
    const dir = this.resolveDir(ctx, owner);
    const savePath = uniqueSavePath(dir, item.getFilename());
    item.setSavePath(savePath);

    const id = randomUUID();
    const state: DownloadState = {
      id,
      profileId: owner.id,
      filename: path.basename(savePath),
      url: item.getURL(),
      savePath,
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      state: 'progressing',
      startedAt: Date.now(),
    };
    this.downloads.set(id, state);
    this.items.set(id, item);
    this.notify(true);

    item.on('updated', (_e, itemState) => {
      state.receivedBytes = item.getReceivedBytes();
      state.totalBytes = item.getTotalBytes();
      state.filename = sanitizeFilename(item.getFilename() || state.filename);
      if (itemState === 'interrupted') {
        state.state = 'interrupted';
      } else {
        state.state = item.isPaused() ? 'paused' : 'progressing';
      }
      this.notify(false);
    });

    item.once('done', (_e, doneState) => {
      state.receivedBytes = item.getReceivedBytes();
      state.totalBytes = item.getTotalBytes();
      state.filename = sanitizeFilename(item.getFilename() || state.filename);
      state.state = doneState;
      this.pruneHistory(); // 'completed' | 'cancelled' | 'interrupted'
      this.items.delete(id);
      this.notify(true);
      if (doneState === 'completed') this.notifyCompleted(state);
    });
}

  /** All downloads (live + restored history), newest first. Copies, not references. */
  list(): DownloadState[] {
    return [...this.downloads.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((d) => ({ ...d }));
  }

  /**
   * Restore persisted download history. Restored entries have no live
   * DownloadItem, so anything recorded as in-flight becomes 'interrupted'.
   * Existing (live) entries win over restored ones with the same id.
   */
  restore(metadata: DownloadState[]): void {
    if (!Array.isArray(metadata)) return;
    for (const entry of metadata) {
      if (
        !entry ||
        typeof entry.id !== 'string' ||
        typeof entry.profileId !== 'string' ||
        typeof entry.filename !== 'string' ||
        typeof entry.savePath !== 'string' ||
        typeof entry.startedAt !== 'number' ||
        this.downloads.has(entry.id)
      ) continue;
      const state: DownloadState = { ...entry };
      if (state.state === 'progressing' || state.state === 'paused') {
        state.state = 'interrupted';
      }
      this.downloads.set(state.id, state);
    }
    this.pruneHistory();
  }

  /**
   * Bound retained history: keep the newest 200 finished downloads.
   * Live (progressing/paused) entries are never evicted.
   */
  private pruneHistory(): void {
    const finished = [...this.downloads.values()]
      .filter((d) => d.state !== 'progressing' && d.state !== 'paused')
      .sort((a, b) => b.startedAt - a.startedAt);
    for (const old of finished.slice(200)) this.downloads.delete(old.id);
  }

  /**
   * Profile deleted: cancel its live downloads and drop its metadata so the
   * maps cannot grow across profile churn. Main MUST call this on delete.
   */
  forgetProfile(profileId: string): void {
    for (const [id, state] of [...this.downloads]) {
      if (state.profileId !== profileId) continue;
      const item = this.items.get(id);
      if (item) {
        try { item.cancel(); } catch { /* already done */ }
        this.items.delete(id);
      }
      this.downloads.delete(id);
    }
    this.notify(true);
  }

  action(id: string, action: DownloadAction): void {
    const state = this.downloads.get(id);
    if (!state) return;
    const item = this.items.get(id);
    try {
      this.runAction(state, item, action);
    } catch {
      // DownloadItem methods can throw if the item finished concurrently;
      // the 'done' event will reconcile state. Never propagate into IPC.
    }
  }

  private runAction(
    state: DownloadState,
    item: DownloadItem | undefined,
    action: DownloadAction,
  ): void {

    switch (action) {
      case 'pause':
        if (item && state.state === 'progressing' && !item.isPaused()) {
          item.pause();
          state.state = 'paused';
          this.notify(true);
        }
        break;
      case 'resume':
        if (item && state.state === 'paused' && item.canResume()) {
          item.resume();
          state.state = 'progressing';
          this.notify(true);
        }
        break;
      case 'cancel':
        if (item && (state.state === 'progressing' || state.state === 'paused')) {
          item.cancel(); // 'done' fires with 'cancelled' and updates state.
        }
        break;
      case 'open':
        // Only ever on explicit user action, only for a completed file that exists.
        if (state.state === 'completed' && state.savePath && fs.existsSync(state.savePath)) {
          void shell.openPath(state.savePath).catch(() => undefined);
        }
        break;
      case 'showInFolder':
        if (state.state === 'completed' && state.savePath && fs.existsSync(state.savePath)) {
          shell.showItemInFolder(state.savePath);
        }
        break;
    }
  }

  private resolveDir(ctx: AttachContext | undefined, profile: Profile): string {
    let dir = '';
    try {
      dir = ctx ? ctx.getDownloadDir(profile) : '';
    } catch {
      dir = '';
    }
    if (!dir || !path.isAbsolute(dir)) {
      dir =
        profile.downloadDir && path.isAbsolute(profile.downloadDir)
          ? profile.downloadDir
          : path.join(os.homedir(), 'Downloads');
    }
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // Fall back to the OS downloads folder rather than losing the download.
      dir = path.join(os.homedir(), 'Downloads');
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* setSavePath will surface the error */ }
    }
    return dir;
  }

  /** Throttle progress notifications to ~4/sec; state transitions go immediately. */
  private notify(immediate: boolean): void {
    const now = Date.now();
    if (immediate || now - this.lastNotify >= 250) {
      if (this.notifyTimer) { clearTimeout(this.notifyTimer); this.notifyTimer = null; }
      this.lastNotify = now;
      try { this.onChange(); } catch { /* UI callback must not break downloads */ }
      return;
    }
    if (!this.notifyTimer) {
      this.notifyTimer = setTimeout(() => {
        this.notifyTimer = null;
        this.lastNotify = Date.now();
        try { this.onChange(); } catch { /* as above */ }
      }, 250 - (now - this.lastNotify));
      // Don't keep the main process alive just for a pending UI refresh.
      if (typeof this.notifyTimer === 'object' && 'unref' in this.notifyTimer) this.notifyTimer.unref();
    }
  }

  private notifyCompleted(state: DownloadState): void {
    try {
      if (Notification.isSupported()) {
        new Notification({ title: 'Download complete', body: state.filename }).show();
      }
    } catch {
      // Notifications are best-effort; never fail a download over one.
    }
  }
}
