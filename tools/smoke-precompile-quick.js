'use strict';
// Runs the real precompile path for one port, cancels after N seconds, and
// prints the first log lines so a bad argv is obvious without waiting minutes.
//   node tools/smoke-precompile-quick.js [repo] [seconds]
const path = require('path');
const { runPrecompile, buildPrecompileArgs } = require('../src/main/engine/precompile');
const { AdapterRegistry } = require('../src/main/adapters');
const { defaultDataDir } = require('../src/main/lib/paths');

const repo = process.argv[2] || 'trustno1-coder/VIctory-NVIDIA';
const seconds = Number(process.argv[3] || 15);
const dataDir = defaultDataDir();
const registry = new AdapterRegistry({ bundledFile: path.join(__dirname, '..', 'resources', 'adapters.json'), dataDir });
const adapter = registry.list().find((a) => a.repo === repo);
if (!adapter) { console.error('no adapter', repo); process.exit(2); }

const settings = {
  dataDir,
  gameDir: 'G:\\GTA6',
  gameExe: 'G:\\GTA6\\game_scarlett_master.exe',
  precompile: { cacheMode: 'shared', cacheDir: '', jobs: 8, mode: 'auto', extraArgs: [] },
  params: {},
};
const installed = { portDir: path.join(dataDir, 'ports', repo.replace('/', '_')), exe: adapter.launch.exe };
const plan = buildPrecompileArgs({ adapter, settings, installed, gameExe: settings.gameExe, repo });
console.log('[plan]', plan.exe);
console.log('[args]', plan.args.join(' '));
console.log('[env]', Object.entries(plan.env).map(([k, v]) => `${k}=${v}`).join(' '));

const logs = [];
const job = {
  cancelled: false,
  attach() {},
  log(line, level) { const t = String(line).trim(); if (t) { logs.push(t); console.log('[log]', t.slice(0, 200)); } },
  setProgress(p, stage, note) { if (note) console.log('[prog]', Math.round(p) + '%', note.toString().slice(0, 120)); },
};

(async () => {
  const timer = setTimeout(() => { job.cancelled = true; }, seconds * 1000);
  try {
    await runPrecompile({ job, adapter, settings, installed, gameExe: settings.gameExe, repo });
    console.log('[done] precompile finished');
  } catch (err) {
    console.log('[stop]', err.message);
  } finally {
    clearTimeout(timer);
  }
  const bad = logs.filter((l) => /cannot be used multiple times|number would be zero|error:/i.test(l));
  console.log(bad.length ? '[FAIL] ' + bad.join(' | ') : '[OK] argv accepted by the port');
})();
