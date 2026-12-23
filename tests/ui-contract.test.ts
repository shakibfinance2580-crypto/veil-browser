// UI / IPC contract tests.
//
// These read the source tree as text (node environment, no DOM, no Electron)
// and pin the cross-process contract that unit tests of individual modules
// cannot see: every renderer API method must exist in preload AND be handled
// in main, every panel must be exported AND wired into the shell, the shell
// must stay sandboxed, and no fake/unfinished markers may ship.
//
// Class-name coverage is deliberately two-tier because a UI overhaul may land
// markup and CSS in separate commits:
//   1. A small set of CRITICAL structural classes must always be defined in
//      styles.css (hard failure — the layout breaks without them).
//   2. Overall, at most max(10, 15% of used classes) may be undefined. This
//      tolerates in-flight renames while still catching wholesale CSS loss or
//      a large batch of unstyled markup. The missing list is printed in the
//      failure message so it can be burned down.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

const types = read('src/shared/types.ts');
const preload = read('src/main/preload.ts');
const main = read('src/main/main.ts');
const app = read('src/renderer/App.tsx');
const components = read('src/renderer/components.tsx');
const styles = read('src/renderer/styles.css');
const indexHtml = read('index.html');
const license = read('src/core/license.ts');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/** Method names declared in the VeilApi interface, in declaration order. */
function veilApiMethods(): string[] {
  const start = types.indexOf('export interface VeilApi');
  expect(start, 'VeilApi interface not found in src/shared/types.ts').toBeGreaterThan(-1);
  const block = types.slice(start, types.indexOf('\n}', start));
  return [...block.matchAll(/^\s{2}(\w+)\s*\(/gm)].map((m) => m[1]);
}

const PANELS = [
  'ProfilesPanel', 'PrivacyPanel', 'ProxyPanel', 'DownloadsPanel',
  'HistoryPanel', 'BookmarksPanel', 'SettingsPanel', 'DiagnosticsPanel',
  'PremiumPanel', 'AboutPanel',
] as const;

describe('IPC contract: VeilApi <-> preload <-> main', () => {
  const methods = veilApiMethods();

  it('declares a non-trivial API surface', () => {
    expect(methods.length).toBeGreaterThanOrEqual(20);
    expect(new Set(methods).size).toBe(methods.length);
  });

  it('every VeilApi method is exposed by preload on its veil:<method> channel', () => {
    for (const method of methods) {
      if (method === 'onState') {
        // Subscription, not invoke: preload listens, main pushes.
        expect(preload, 'preload must subscribe to veil:state').toContain("ipcRenderer.on('veil:state'");
        expect(preload, 'onState must return an unsubscribe').toContain('removeListener');
        continue;
      }
      expect(preload, `preload missing invoke channel for ${method}`)
        .toContain(`ipcRenderer.invoke('veil:${method}'`);
      expect(preload, `preload api object missing ${method}`).toMatch(new RegExp(`\\b${method}:`));
    }
  });

  it('every VeilApi method has a handler in main (onState is pushed by main)', () => {
    for (const method of methods) {
      if (method === 'onState') {
        expect(main, 'main must push state on veil:state').toContain("send('veil:state'");
        continue;
      }
      // Handler may be formatted across lines: ipcMain.handle(\n 'veil:x', ...)
      // Accept direct ipcMain.handle(...) or a safeHandle/handle wrapper.
      const handler = new RegExp(`(?:ipcMain\\.handle|safeHandle|handle)\\(\\s*'veil:${method}'`);
      expect(handler.test(main), `main missing handler registration for veil:${method}`).toBe(true);
    }
  });

  it('preload exposes exactly one bridge and leaks no Node/Electron objects', () => {
    const exposes = preload.match(/exposeInMainWorld\(/g) ?? [];
    expect(exposes).toHaveLength(1);
    expect(preload).toContain("exposeInMainWorld('veil'");
    expect(preload).not.toMatch(/exposeInMainWorld\([^,]+,\s*(ipcRenderer|require|process|Buffer)\b/);
  });

  it('no orphan veil: channels in preload that main does not know about', () => {
    const preloadChannels = new Set(
      [...preload.matchAll(/'(veil:[\w]+)'/g)].map((m) => m[1]),
    );
    for (const channel of preloadChannels) {
      expect(main.includes(`'${channel}'`), `channel ${channel} used in preload but absent in main`).toBe(true);
    }
  });
});

describe('panel wiring', () => {
  it('every panel is exported from components.tsx', () => {
    for (const panel of PANELS) {
      expect(components, `${panel} not exported`).toMatch(
        new RegExp(`export\\s+(function|const)\\s+${panel}\\b`),
      );
    }
  });

  it('every panel is referenced by the App shell', () => {
    for (const panel of PANELS) {
      expect(app, `${panel} not referenced in App.tsx`).toContain(panel);
    }
  });

  it('panels call the real bridge (no inert panels)', () => {
    // Count across the whole renderer: panels may use window.veil directly
    // or a local alias; either way the UI must be wired to the real bridge.
    const calls = `${app}\n${components}`.match(/window\.veil\.|\bveil\.\w+\(/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(12);
  });
});

describe('no fake / unfinished markers in shipped source', () => {
  const files = walk(path.join(root, 'src'));

  it('no TODO/FIXME/mock/coming-soon/lorem markers', () => {
    const banned = /\b(TODO|FIXME|XXX|HACK|mock|mocked|coming soon|not implemented|lorem ipsum)\b/i;
    const offenders: string[] = [];
    for (const file of files) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (banned.test(line)) offenders.push(`${path.relative(root, file)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders, `fake/unfinished markers found:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('"placeholder" only as the legitimate JSX input attribute', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      src.split('\n').forEach((line, i) => {
        // Strip legitimate placeholder="..." / placeholder={...} attributes.
        const stripped = line.replace(/placeholder\s*=\s*("[^"]*"|\{[^}]*\})/g, '');
        if (/\bplaceholder\b/i.test(stripped)) {
          offenders.push(`${path.relative(root, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders, `non-attribute "placeholder" mentions:\n${offenders.join('\n')}`).toEqual([]);
  });

  it('no alert()-based stub interactions in the renderer', () => {
    expect(app).not.toMatch(/\balert\s*\(/);
    expect(components).not.toMatch(/\balert\s*\(/);
  });
});

describe('security posture (static checks)', () => {
  it('renderer + web contents are sandboxed with context isolation', () => {
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/nodeIntegration:\s*false/);
    expect(main).not.toMatch(/contextIsolation:\s*false/);
    expect(main).not.toMatch(/nodeIntegration:\s*true/);
    expect(main).not.toMatch(/sandbox:\s*false/);
    // Both the app window and per-tab web contents need the trio.
    expect((main.match(/contextIsolation:\s*true/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((main.match(/sandbox:\s*true/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('no TLS bypass anywhere in main-process source', () => {
    for (const file of walk(path.join(root, 'src', 'main'))) {
      const src = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        // Defensively REMOVING the bypass switch is good practice, not a bypass.
        .replace(/.*removeSwitch\('ignore-certificate-errors'\).*/g, '');
      expect(src, file).not.toMatch(/ignore-certificate-errors|rejectUnauthorized:\s*false/);
      // certificate-error handler, if present, must not approve (callback(true)).
      expect(src, file).not.toMatch(/certificate-error[\s\S]{0,200}callback\(true\)/);
    }
  });

  it('every shell.openExternal call is guarded by URL validation nearby', () => {
    const lines = main.split('\n');
    const callSites = lines
      .map((line, i) => ({ line, i }))
      .filter(({ line }) => /shell\.openExternal\(/.test(line) && !line.trim().startsWith('//'));
    expect(callSites.length).toBeGreaterThan(0);
    for (const { i } of callSites) {
      // Heuristic: a validation token must appear in the enclosing ~6 lines
      // above the call (the if-condition that guards it).
      const window_ = lines.slice(Math.max(0, i - 6), i + 1).join('\n');
      expect(
        /isSafeExternalUrl|isAllowedNavigation/.test(window_),
        `shell.openExternal at main.ts:${i + 1} has no validation guard nearby`,
      ).toBe(true);
    }
  });

  it('index.html carries a restrictive CSP', () => {
    expect(indexHtml).toMatch(/http-equiv=["']Content-Security-Policy["']/i);
    const csp = indexHtml.match(/Content-Security-Policy["']\s+content="([^"]+)"/i)?.[1] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it('webview attach and renderer navigation are locked down', () => {
    expect(main).toMatch(/will-attach-webview/);
    expect(main).toMatch(/setWindowOpenHandler/);
  });
});

describe('entitlement constants', () => {
  it('free = 2 profiles, premium = 10 profiles', () => {
    expect(license).toMatch(/FREE_MAX_PROFILES\s*=\s*2\b/);
    expect(license).toMatch(/PREMIUM_MAX_PROFILES\s*=\s*10\b/);
  });

  it('premium is verified cryptographically, not by an editable flag', () => {
    expect(license).toMatch(/verify\(/);
    expect(license).toMatch(/EMBEDDED_PUBLIC_KEY_PEM/);
    expect(license).not.toMatch(/PRIVATE KEY/);
  });
});

describe('class-name coverage (two-tier, overhaul-tolerant)', () => {
  function usedClasses(): Set<string> {
    const used = new Set<string>();
    for (const src of [app, components]) {
      // className="a b", className={'a b'}, className={`a ${cond ? 'b' : ''}`}
      for (const m of src.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{"([^"]*)"\}|\{'([^']*)'\})/g)) {
        const raw = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
        // Keep literal words outside ${...} and quoted words inside it.
        const outside = raw.replace(/\$\{[^}]*\}/g, ' ');
        const insideQuoted = [...raw.matchAll(/'([^']*)'|"([^"]*)"/g)]
          .map((q) => q[1] ?? q[2] ?? '').join(' ');
        for (const cls of `${outside} ${insideQuoted}`.split(/\s+/)) {
          if (/^[A-Za-z][\w-]*[\w]$/.test(cls) || /^[A-Za-z]$/.test(cls)) used.add(cls);
        }
      }
    }
    return used;
  }

  function definedClasses(): Set<string> {
    return new Set([...styles.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]));
  }

  it('critical structural classes are always defined', () => {
    const defined = definedClasses();
    const critical = [
      'app', 'tabbar', 'tab', 'tab-active', 'toolbar', 'nav-btn',
      'addressbar', 'address-input', 'panel', 'panel-nav', 'welcome',
      'btn', 'input', 'select', 'card', 'badge', 'spinner',
    ];
    const missing = critical.filter((c) => !defined.has(c));
    expect(missing, `critical classes missing from styles.css: ${missing.join(', ')}`).toEqual([]);
  });

  it('undefined classes stay within the in-flight allowance', () => {
    const used = usedClasses();
    const defined = definedClasses();
    const missing = [...used].filter((c) => !defined.has(c)).sort();
    const allowance = Math.max(10, Math.ceil(used.size * 0.15));
    // Visible in test output for burn-down, without failing in-flight work.
    if (missing.length > 0) {
      console.info(`[ui-contract] ${missing.length}/${used.size} classes undefined (allowance ${allowance}): ${missing.join(', ')}`);
    }
    expect(
      missing.length,
      `too many undefined classes (${missing.length} > allowance ${allowance}): ${missing.join(', ')}`,
    ).toBeLessThanOrEqual(allowance);
  });

  it('dark and light themes both define the design tokens', () => {
    expect(styles).toMatch(/\[data-theme=['"]light['"]\]/);
    for (const token of ['--bg', '--surface', '--border', '--text', '--accent']) {
      const occurrences = styles.split(token).length - 1;
      expect(occurrences, `${token} should be defined for both themes`).toBeGreaterThanOrEqual(2);
    }
  });
});
