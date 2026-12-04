// Node-vs-bolo benchmark runner.
//
// Measures the same workload programs on native node (baseline) and inside
// the bolo browser container, reporting wall-clock ratios per workload plus
// container boot/install costs. Cold vs warm: the first container boot is
// cold (esbuild deps optimization, wasm compile); re-running in the same
// page measures warm-path execution.
//
// usage: node runner.mjs [--url http://127.0.0.1:5199] [--json out.json]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { WORKLOADS } from './workloads.mjs';

const require = createRequire('/home/ubuntu/repos/bolo/apps/compat-harness/package.json');
const { chromium } = require('playwright-core');

const args = process.argv.slice(2);
const url = args.includes('--url') ? args[args.indexOf('--url') + 1] : 'http://127.0.0.1:5199';
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;

// --- native baseline: wall time parsed out of the workload's own output ---
const nativeResults = {};
for (const [name, source] of Object.entries(WORKLOADS)) {
  const file = '/tmp/bench-native-' + name + '.mjs';
  fs.writeFileSync(file, source);
  const t0 = performance.now();
  let out = '';
  try {
    out = execFileSync(process.execPath, [file], { encoding: 'utf8', timeout: 120000 });
  } catch (e) {
    out = (e.stdout || '') + (e.stderr || '');
  }
  const total = performance.now() - t0;
  const wall = Number((out.match(/wall:(\d+)/) || [])[1] || 0);
  nativeResults[name] = { processWallMs: Math.round(total), workloadWallMs: wall, pass: /PASS/.test(out) };
}
console.log('native baseline done');

// --- bolo measurements ---
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[err]', String(e).slice(0, 120)));
await page.goto(url);

const bootT0 = performance.now();
await page.waitForFunction(() => window.__compatHarness, null, { timeout: 60000 });
await page.evaluate(async () => { await window.__compatHarness.boot(); });
const harnessReadyMs = Math.round(performance.now() - bootT0);

const boloResults = {};
for (const [name, source] of Object.entries(WORKLOADS)) {
  const res = await page.evaluate(async ({ source, name }) => {
    const t0 = performance.now();
    await window.__compatHarness.write('/bench/' + name + '.mjs', source);
    const result = await window.__compatHarness.exec('/bench/' + name + '.mjs');
    return {
      totalMs: Math.round(performance.now() - t0),
      execMs: Math.round(result.duration || 0),
      exitCode: result.exitCode,
      workloadWallMs: Number((result.output.match(/wall:(\d+)/) || [])[1] || 0),
      pass: /PASS/.test(result.output),
    };
  }, { source, name });
  boloResults[name] = res;
  console.log('bolo', name, res.execMs + 'ms', res.pass ? 'pass' : 'FAIL');
}


// --- package-manager install benchmark ---
// Compares bolo's browser-native installer against native npm install for the
// same package sets. Warm re-measurement re-runs the same install (npm cache /
// registry cache effects on both sides).
import { execFileSync as execSync2 } from 'node:child_process';
const INSTALL_SETS = {
  'tiny-is-odd': ['is-odd'],
  'small-lodash': ['lodash-es'],
  'medium-react': ['react', 'react-dom'],
};
const nativeInstall = {};
for (const [name, specs] of Object.entries(INSTALL_SETS)) {
  const dir = '/tmp/bench-npm-' + name;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/package.json', '{"name":"bench","version":"1.0.0"}');
  const time = (label) => {
    const t0 = performance.now();
    try {
      execFileSync('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--silent', ...specs], { cwd: dir, timeout: 180000, stdio: 'pipe' });
    } catch {}
    nativeInstall[name] = nativeInstall[name] || {};
    nativeInstall[name][label] = Math.round(performance.now() - t0);
  };
  time('coldMs');
  fs.rmSync(dir + '/node_modules', { recursive: true, force: true });
  time('warmMs');
}
console.log('native install baseline done');

const boloInstall = {};
for (const [name, specs] of Object.entries(INSTALL_SETS)) {
  boloInstall[name] = {};
  for (const label of ['coldMs', 'warmMs']) {
    const res = await page.evaluate(async ({ specs }) => {
      const t0 = performance.now();
      try {
        await window.__compatHarness.install(specs);
        return { ms: Math.round(performance.now() - t0), ok: true };
      } catch (e) {
        return { ms: Math.round(performance.now() - t0), ok: false, error: String(e).slice(0, 120) };
      }
    }, { specs });
    boloInstall[name][label] = res.ms;
    if (!res.ok) boloInstall[name].error = res.error;
  }
  console.log('bolo install', name, boloInstall[name].coldMs + 'ms cold', boloInstall[name].warmMs + 'ms warm');
}

const report = {
  measuredAt: new Date().toISOString(),
  harnessReadyMs,
  installs: Object.fromEntries(Object.keys(INSTALL_SETS).map((name) => [name, {
    native: nativeInstall[name],
    bolo: boloInstall[name],
    coldRatio: nativeInstall[name].coldMs && boloInstall[name].coldMs
      ? Math.round((boloInstall[name].coldMs / nativeInstall[name].coldMs) * 100) / 100 : null,
    warmRatio: nativeInstall[name].warmMs && boloInstall[name].warmMs
      ? Math.round((boloInstall[name].warmMs / nativeInstall[name].warmMs) * 100) / 100 : null,
  }])),
  workloads: Object.fromEntries(Object.entries(WORKLOADS).map(([name]) => {
    const n = nativeResults[name];
    const b = boloResults[name];
    return [name, {
      native: n,
      bolo: b,
      ratio: n.workloadWallMs && b.workloadWallMs
        ? Math.round((b.workloadWallMs / n.workloadWallMs) * 100) / 100
        : null,
    }];
  })),
};
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 1).slice(0, 1200));
await browser.close();
