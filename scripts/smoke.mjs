// Smoke test: launch the BUILT app (dist/main/main.js via package.json "main")
// headlessly under xvfb and verify the Electron process starts and stays
// alive for 5 seconds without crashing. This checks process startup only —
// it does not assert anything about rendered UI.
// Usage: npm run build && node scripts/smoke.mjs
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

if (!existsSync(path.join(root, 'dist', 'main', 'main.js'))) {
  console.error('FAIL: dist/main/main.js not found — run `npm run build` first.');
  process.exit(1);
}

let electronBin;
try {
  electronBin = require('electron'); // path to the Electron binary
} catch {
  console.error('FAIL: electron package not installed.');
  process.exit(1);
}

const ALIVE_MS = 5000;
const HARD_KILL_MS = 8000;

const child = spawn('xvfb-run', ['-a', electronBin, '--no-sandbox', root], {
  cwd: root,
  env: { ...process.env, VEIL_SMOKE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (d) => { output += d; });
child.stderr.on('data', (d) => { output += d; });

let exited = null;
child.on('exit', (code, signal) => { exited = { code, signal }; });
child.on('error', (err) => { exited = { code: null, signal: null, error: err.message }; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await sleep(ALIVE_MS);

if (exited) {
  console.error(`FAIL: app exited early (code=${exited.code} signal=${exited.signal}${exited.error ? ` error=${exited.error}` : ''})`);
  if (output.trim()) console.error('--- app output ---\n' + output.trim());
  process.exit(1);
}

console.log(`PASS: Veil Browser stayed alive for ${ALIVE_MS / 1000}s under xvfb.`);
child.kill('SIGTERM');
await Promise.race([new Promise((r) => child.on('exit', r)), sleep(HARD_KILL_MS - ALIVE_MS)]);
if (!exited) child.kill('SIGKILL');
process.exit(0);
