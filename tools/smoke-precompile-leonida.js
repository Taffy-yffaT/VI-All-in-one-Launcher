'use strict';
/**
 * Real precompile check for the leonida port.
 *
 * Drives the same code path the app uses (buildPrecompileArgs + runPrecompile),
 * which is the only way to prove that `translate --warm all` really fills the
 * chosen cache folder and that the launch step will find it.
 *
 *   node tools/smoke-precompile-leonida.js [cacheDir]
 */
const fs = require('fs');
const path = require('path');
const { runPrecompile, buildPrecompileArgs } = require('../src/main/engine/precompile');
const { AdapterRegistry } = require('../src/main/adapters');
const { defaultDataDir } = require('../src/main/lib/paths');

const ROOT = path.resolve(__dirname, '..');
const REPO = process.env.SMOKE_REPO || 'ProjectLeonidaL/leonida';
const settingsPath = path.join(defaultDataDir(), 'settings.json');
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
if (process.argv[2]) settings.precompile = { ...(settings.precompile || {}), cacheDir: path.resolve(process.argv[2]) };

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

const job = {
  log(text, level) {
    const line = String(text).trimEnd();
    if (!line) return;
    console.log(`[${level || 'info'}] ${line.slice(0, 200)}`);
  },
  setProgress(p, phase, detail) {
    process.stdout.write(`\r进度 ${String(p).padStart(3)}%  ${phase || ''} ${detail || ''}`.slice(0, 140));
  },
  attach() {},
  finish(state, result) {
    this.state = state;
    this.result = result;
  },
};

(async () => {
  const plan = buildPrecompileArgs({
    adapter,
    settings,
    installed,
    gameExe: settings.gameExe,
    repo: REPO,
  });
  console.log(`预编译程序：${plan.exe}`);
  console.log(`参数：${plan.args.join(' ')}`);
  console.log(`缓存目录：${plan.cacheDir}`);
  const started = Date.now();
  try {
    const res = await runPrecompile({
      job,
      adapter,
      settings,
      installed,
      gameExe: settings.gameExe,
      cacheDir: plan.cacheDir,
      repo: REPO,
    });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`\n预编译完成：exit=${res.exitCode} 用时 ${secs}s 缓存=${res.cacheDir}`);
    process.exit(0);
  } catch (err) {
    console.error(`\n预编译失败：${err.message}`);
    process.exit(1);
  }
})();
