'use strict';
/**
 * Bounded real launch check for the victory family.
 *
 * Starts the deployed port through startPort() exactly like the app does, lets
 * it run for a while, then kills it. Proves two things the unit tests cannot:
 *   1. the full adapter template survives the silent-plan path
 *   2. the Series S profile gets past the allocation that used to raise
 *      EXCEPTION_BREAKPOINT (0x80000003)
 *
 *   node tools/smoke-launch-series-s.js [seconds]
 */
const fs = require('fs');
const path = require('path');
const { startPort, findGameExe } = require('../src/main/engine/launch');
const { AdapterRegistry } = require('../src/main/adapters');
const { defaultDataDir } = require('../src/main/lib/paths');
const { detectSilentPlan } = require('../src/main/engine/headless');

const ROOT = path.resolve(__dirname, '..');
const SECONDS = Number(process.argv[2] || 150);
const SERIES_S = process.argv[3] !== 'series-x';
const REPO = 'trustno1-coder/VIctory-NVIDIA';

const settingsPath = path.join(defaultDataDir(), 'settings.json');
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
const registry = new AdapterRegistry({ bundledFile: path.join(ROOT, 'resources', 'adapters.json'), dataDir: defaultDataDir() });
const adapter = registry.get(REPO);
const installed = settings.installed[REPO];
if (!adapter || !installed) {
  console.error('适配配置或部署记录缺失');
  process.exit(1);
}

const gameExe = settings.gameExe || findGameExe(settings.gameDir);
const logs = [];
const job = {
  log(text, level) {
    const line = String(text);
    logs.push({ text: line, level: level || 'info' });
    console.log(`  [${level || 'info'}] ${line.slice(0, 200)}`);
  },
  attach() {},
  finish(state, result) { this.state = state; this.result = result; },
};

(async () => {
  const silentPlan = settings.launch?.silent !== false
    ? await detectSilentPlan({ portDir: installed.portDir, exe: installed.exe, adapter })
    : null;
  console.log(`静默方案：${silentPlan?.ok ? silentPlan.exe : '无'}`);

  const s = { ...settings, params: { ...settings.params, seriesS: SERIES_S } };
  const res = startPort({ job, adapter, settings: s, installed, gameExe, cacheDir: '', silentPlan });
  console.log(`PID=${res.child.pid}  运行 ${SECONDS}s 后结束…`);

  const started = Date.now();
  const done = new Promise((resolve) => {
    const tick = setInterval(() => {
      if (job.state || Date.now() - started > SECONDS * 1000) {
        clearInterval(tick);
        resolve();
      }
    }, 500);
  });
  await done;

  const alive = !job.state;
  if (alive) {
    console.log(`\n${SECONDS}s 后仍在运行 -> 判定成功，结束进程`);
    try {
      require('child_process').execFile('taskkill', ['/pid', String(res.child.pid), '/t', '/f'], () => {});
    } catch { /* ignore */ }
  } else {
    console.log(`\n提前结束：state=${job.state} result=${JSON.stringify(job.result)}`);
  }

  // Read the newest victory log the port itself wrote.
  const dir = path.join(process.env.LOCALAPPDATA || '', 'victory', 'logs');
  let newest = null;
  try {
    newest = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith('victory-nvidia') && n.endsWith('.log'))
      .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)[0];
  } catch { /* ignore */ }
  if (newest) {
    const full = path.join(dir, newest.n);
    const text = fs.readFileSync(full, 'utf8');
    const head = text.split('\n')[0] || '';
    console.log(`\n最新日志：${newest.n}`);
    console.log(`  档位：${/console=series-s/.test(head) ? 'series-s ✓' : 'series-x ✗'}`);
    console.log(`  XMemVirtualAlloc refused：${/XMemVirtualAlloc refused/.test(text) ? '出现 ✗' : '无 ✓'}`);
    console.log(`  崩溃标记：${/BacktraceBreakpad|crashcontext/.test(text) ? '有 ✗' : '无 ✓'}`);
  }
  process.exit(alive ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
