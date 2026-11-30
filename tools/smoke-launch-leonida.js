'use strict';
/**
 * Bounded real launch check for the leonida port.
 *
 * Starts the deployed port through startPort() exactly like the app does, lets
 * it run for a while, then kills it. Proves the two things the unit tests
 * cannot:
 *   1. the game path reaches leonida (no "no game directory configured")
 *   2. the cache folder is honoured (LEONIDA_CACHE_DIR) and the port boots
 *
 *   node tools/smoke-launch-leonida.js [seconds] [series-s|series-x]
 */
const fs = require('fs');
const path = require('path');
const { startPort, findGameExe } = require('../src/main/engine/launch');
const { AdapterRegistry } = require('../src/main/adapters');
const { defaultDataDir } = require('../src/main/lib/paths');
const { detectSilentPlan } = require('../src/main/engine/headless');
const { portCacheDir } = require('../src/main/engine/precompile');

const ROOT = path.resolve(__dirname, '..');
const SECONDS = Number(process.argv[2] || 90);
const SERIES_S = process.argv[3] !== 'series-x';
const REPO = process.env.SMOKE_REPO || 'ProjectLeonidaL/leonida';

const settingsPath = path.join(defaultDataDir(), 'settings.json');
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
const registry = new AdapterRegistry({
  bundledFile: path.join(ROOT, 'resources', 'adapters.json'),
  dataDir: defaultDataDir(),
});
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
    console.log(`  [${level || 'info'}] ${line.slice(0, 220)}`);
  },
  attach() {},
  finish(state, result) {
    this.state = state;
    this.result = result;
  },
};

(async () => {
  const silentPlan = settings.launch?.silent !== false
    ? await detectSilentPlan({ portDir: installed.portDir, exe: installed.exe, adapter })
    : null;
  console.log(`静默方案：${silentPlan?.ok ? `${silentPlan.exe} ${JSON.stringify(silentPlan.args)}` : '无'}`);
  console.log(`游戏主程序：${gameExe}`);
  console.log(`Series S：${SERIES_S}`);

  const s = { ...settings, params: { ...settings.params, seriesS: SERIES_S } };
  const cacheDir = process.env.SMOKE_NO_CACHE ? '' : portCacheDir(settings, REPO);
  if (cacheDir) console.log(`缓存目录：${cacheDir}`);
  const res = startPort({ job, adapter, settings: s, installed, gameExe, cacheDir, silentPlan });
  console.log(`PID=${res.child.pid}  运行 ${SECONDS}s 后结束…\n`);

  const started = Date.now();
  await new Promise((resolve) => {
    const tick = setInterval(() => {
      if (job.state || Date.now() - started > SECONDS * 1000) {
        clearInterval(tick);
        resolve();
      }
    }, 500);
  });

  const alive = !job.state;
  if (alive) {
    console.log(`\n${SECONDS}s 后仍在运行 -> 判定成功，结束进程`);
    try {
      require('child_process').execFile('taskkill', ['/pid', String(res.child.pid), '/t', '/f'], () => {});
    } catch { /* ignore */ }
  } else {
    console.log(`\n提前结束：state=${job.state} result=${JSON.stringify(job.result)}`);
  }

  const text = logs.map((l) => l.text).join('\n');
  const checks = [
    ['没有缺游戏目录的报错', !/no game directory configured/i.test(text)],
    ['命令行带上了游戏主程序', res.args.includes(gameExe)],
    ['命令行带上了 --execute', res.args.includes('--execute')],
    ['传入了 LEONIDA_GAME_DIR', res.env.LEONIDA_GAME_DIR === settings.gameDir],
    ['传入了 LEONIDA_CACHE_DIR', !cacheDir || res.env.LEONIDA_CACHE_DIR === cacheDir],
    ['画面参数改写成环境变量', typeof res.env.LEONIDA_FULLSCREEN_RES === 'string'
      && /^\d+x\d+$/.test(res.env.LEONIDA_FULLSCREEN_RES)
      && typeof res.env.LEONIDA_DLSS === 'string'
      && /^\d+$/.test(res.env.LEONIDA_FRAME_INTERVAL_US || '')],
    ['没有把 --res 硬塞给 leonida', !res.args.includes('--res')],
    ['标题程序已绑定', /bound .*game_scarlett|title\s+7952987A/i.test(text) || /console\s+Xbox/i.test(text)],
  ];
  if (SERIES_S) checks.push(['控制台档为 Series S', /console\s+Xbox Series S/i.test(text)]);
  let failed = 0;
  console.log('');
  for (const [name, ok] of checks) {
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
  }
  console.log(`\n结论：${failed === 0 ? '通过' : `${failed} 项未通过`}`);
  process.exit(failed === 0 && alive ? 0 : 1);
})();
