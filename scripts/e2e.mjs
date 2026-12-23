// End-to-end test: launches the BUILT Veil Browser (real Electron, no
// Playwright) headlessly and verifies startup, the preload bridge, the
// rendered UI screenshot, first-run profile creation, persistence across a
// second launch, and clean shutdown.
//
// Usage: npm run build && node scripts/e2e.mjs
// Exit code 0 only if every check passes. Prints PASS/FAIL per check.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const LAUNCH_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 5_000;
const MIN_SCREENSHOT_BYTES = 5_000; // a real rendered window, not a blank 1x1

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Kill the whole process group (xvfb-run + Xvfb + Electron children). */
function killTree(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal); // negative pid = process group
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

/**
 * Launch the app once in VEIL_SMOKE mode (main captures a screenshot, logs
 * VEIL_SMOKE_OK with the bridge type, then quits by itself).
 * Resolves { code, signal, output, timedOut } — never rejects.
 */
async function launchOnce(electronBin, userDataDir, shotPath) {
  const args = ['--no-sandbox', `--user-data-dir=${userDataDir}`, root];
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
  const [cmd, cmdArgs] = useXvfb
    ? ['xvfb-run', ['-a', electronBin, ...args]]
    : [electronBin, args];

  const child = spawn(cmd, cmdArgs, {
    cwd: root,
    detached: true, // own process group so killTree reaches every child
    env: { ...process.env, VEIL_SMOKE: '1', VEIL_SMOKE_SHOT: shotPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });

  let timedOut = false;
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', (err) => resolve({ code: null, signal: null, error: err.message }));
  });

  const outcome = await Promise.race([
    exitPromise,
    sleep(LAUNCH_TIMEOUT_MS).then(() => null),
  ]);

  if (outcome === null) {
    timedOut = true;
    killTree(child, 'SIGTERM');
    const graceful = await Promise.race([exitPromise, sleep(KILL_GRACE_MS).then(() => null)]);
    if (graceful === null) {
      killTree(child, 'SIGKILL');
      await Promise.race([exitPromise, sleep(KILL_GRACE_MS)]);
    }
    return { code: null, signal: 'timeout', output, timedOut };
  }
  return { ...outcome, output, timedOut };
}

function readDataFile(userDataDir) {
  const file = path.join(userDataDir, 'veil-data.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  if (!check('built app exists (dist/main/main.js)',
    existsSync(path.join(root, 'dist', 'main', 'main.js')),
    'run `npm run build` first')) {
    return finish();
  }

  let electronBin;
  try {
    electronBin = require('electron');
  } catch {
    check('electron binary available', false, 'electron package not installed');
    return finish();
  }
  check('electron binary available', typeof electronBin === 'string' && existsSync(electronBin));

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'veil-e2e-'));
  const userDataDir = path.join(tmp, 'user-data');
  try {
    // ---- First launch: fresh profile -------------------------------------
    const shot1 = path.join(tmp, 'shot1.png');
    const run1 = await launchOnce(electronBin, userDataDir, shot1);

    check('first launch: smoke hook reports OK',
      run1.output.includes('VEIL_SMOKE_OK'),
      run1.timedOut ? `timed out after ${LAUNCH_TIMEOUT_MS / 1000}s` : tail(run1.output));
    check('first launch: preload bridge present (bridge=object)',
      /VEIL_SMOKE_OK.*bridge=object/.test(run1.output));
    check('first launch: window title is Veil Browser',
      /VEIL_SMOKE_OK title=Veil Browser/.test(run1.output));
    check('first launch: clean shutdown (exit 0, no timeout)',
      !run1.timedOut && run1.code === 0,
      `code=${run1.code} signal=${run1.signal}`);

    const shotSize = existsSync(shot1) ? statSync(shot1).size : 0;
    check('first launch: screenshot captured and non-trivial',
      shotSize >= MIN_SCREENSHOT_BYTES, `${shotSize} bytes`);

    const data1 = readDataFile(userDataDir);
    check('first launch: veil-data.json created', data1 !== null);
    const profiles1 = Array.isArray(data1?.profiles) ? data1.profiles : [];
    check('first launch: exactly 1 default profile', profiles1.length === 1,
      profiles1.length ? `name=${profiles1[0].name}` : 'none');
    check('first launch: activeProfileId points at the default profile',
      profiles1.length === 1 && data1.activeProfileId === profiles1[0].id);

    // ---- Second launch: persistence --------------------------------------
    const shot2 = path.join(tmp, 'shot2.png');
    const run2 = await launchOnce(electronBin, userDataDir, shot2);

    check('second launch: smoke hook reports OK + bridge',
      /VEIL_SMOKE_OK.*bridge=object/.test(run2.output), tail(run2.output));
    check('second launch: clean shutdown (exit 0, no timeout)',
      !run2.timedOut && run2.code === 0,
      `code=${run2.code} signal=${run2.signal}`);

    const data2 = readDataFile(userDataDir);
    const profiles2 = Array.isArray(data2?.profiles) ? data2.profiles : [];
    check('persistence: same single profile reused (no duplicate created)',
      profiles1.length === 1 && profiles2.length === 1 && profiles2[0].id === profiles1[0].id,
      `before=${profiles1[0]?.id ?? '-'} after=${profiles2[0]?.id ?? '-'}`);
    check('persistence: profile data intact (privacy + proxy config present)',
      profiles2.length === 1
        && typeof profiles2[0].privacy === 'object'
        && typeof profiles2[0].proxy === 'object');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  finish();
}

function tail(output) {
  const lines = output.trim().split('\n').filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 160) : 'no output';
}

function finish() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nE2E: ${results.length - failed.length}/${results.length} checks passed.`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('FAIL  e2e harness error —', err?.message ?? err);
  process.exit(1);
});
