'use strict';
/**
 * Headless engine test — no Electron needed.
 *
 *   node tools/test-engine.js deploy  OnlyMoisties/GTA6-BootTest
 *   node tools/test-engine.js launch  trustno1-coder/VIctory-NVIDIA
 *   node tools/test-engine.js preload trustno1-coder/VIctory-NVIDIA --dry
 *
 * Everything is written under <repo>/test-out so the real data dir is untouched.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { Store } = require('../src/main/store');
const { AdapterRegistry } = require('../src/main/adapters');
const { Catalog } = require('../src/main/catalog');
const { Job } = require('../src/main/lib/job');
const { deployPort } = require('../src/main/deploy');
const { buildLaunch, startPort, findGameExe } = require('../src/main/engine/launch');
const { runPrecompile, resolveCacheDir, portCacheDir, precompileSupport } = require('../src/main/engine/precompile');

const OUT = path.join(ROOT, 'test-out');
const DATA = path.join(OUT, 'data');

function makeStack() {
  fs.mkdirSync(DATA, { recursive: true });
  const store = new Store(DATA);
  const registry = new AdapterRegistry({ bundledFile: path.join(ROOT, 'resources', 'adapters.json'), dataDir: DATA });
  const catalog = new Catalog({ registry, dataDir: DATA });
  return { store, registry, catalog };
}

/** Settings the way the main process hands them to the engines. */
function engineSettings(store) {
  return { ...store.get(), dataDir: DATA };
}

function wire(job) {
  job.on('log', (entry) => console.log(`  [${entry.level}] ${entry.text}`));
  job.on('progress', (p) => {
    if (p.percent >= 100 || Math.round(p.percent) % 10 === 0) console.log(`  ${String(Math.round(p.percent)).padStart(3)}% ${p.phase}${p.detail ? ' — ' + p.detail : ''}`);
  });
  return job;
}

async function cmdDeploy(repo) {
  const { store, registry, catalog } = makeStack();
  const adapter = registry.get(repo);
  if (!adapter) throw new Error(`没有适配：${repo}`);
  console.log(`部署 ${repo} · ${adapter.familyLabel} · 可部署=${adapter.deployable}`);
  if (!adapter.deployable) {
    console.log(`跳过：${adapter.skipReason}`);
    return;
  }
  const job = wire(new Job({ kind: 'deploy', label: repo }));
  const entry = await deployPort({
    job,
    adapter,
    catalog,
    store,
    deployRoot: path.join(OUT, 'ports'),
    downloadsDir: path.join(OUT, 'downloads'),
  });
  console.log('\n结果：');
  console.log(JSON.stringify(entry, null, 2));
  const exePath = path.join(entry.portDir, entry.exe);
  console.log(`启动程序存在：${fs.existsSync(exePath)}`);
}

async function cmdLaunch(repo) {
  const { store, registry, catalog } = makeStack();
  const adapter = registry.get(repo);
  const settings = engineSettings(store);
  settings.gameDir = process.env.LAUNCHER_VI_GAME_DIR || 'G:\\GTA6';
  settings.params = { ...settings.params, res: '4k', dlss: 'balanced', framegen: 2, fgType: 'dlss', fps: 120 };
  const gameExe = findGameExe(settings.gameDir);
  console.log(`游戏目录：${settings.gameDir}`);
  console.log(`游戏程序：${gameExe || '未找到'}`);
  const installed = { portDir: path.join(OUT, 'ports', repo.replace(/[\\/]/g, '_')), exe: adapter.launch.exe };
  const cacheDir = resolveCacheDir(settings);
  const built = buildLaunch({ adapter, settings, installed, gameExe, cacheDir });
  const portExe = path.join(installed.portDir, installed.exe);
  console.log(`\n命令行：\n  "${portExe}" ${built.args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`);
  console.log(`工作目录：${path.dirname(portExe)}`);
  console.log(`缓存目录：${cacheDir}`);
  console.log(`环境变量：${JSON.stringify(built.env, null, 2)}`);
  if (process.argv.includes('--run')) {
    const job = wire(new Job({ kind: 'launch', label: repo }));
    const res = await startPort({ job, adapter, settings, installed, gameExe });
    console.log('已启动 pid', res.pid);
  }
}

async function cmdPreload(repo) {
  const { store, registry } = makeStack();
  const adapter = registry.get(repo);
  const settings = engineSettings(store);
  settings.gameDir = process.env.LAUNCHER_VI_GAME_DIR || 'G:\\GTA6';
  settings.precompile = { ...settings.precompile, jobs: 16, mode: 'used' };
  const support = precompileSupport(adapter);
  console.log(`预编译支持：${support.supported ? '是' : '否'} ${support.reason || ''}`);
  console.log(`缓存目录：${resolveCacheDir(settings)}`);
  console.log(`该端口缓存：${portCacheDir(settings, repo)}`);
  const installed = { portDir: path.join(OUT, 'ports', repo.replace(/[\\/]/g, '_')), exe: adapter.launch.exe };
  const gameExe = findGameExe(settings.gameDir);
  const job = wire(new Job({ kind: 'precompile', label: repo }));
  if (process.argv.includes('--dry')) {
    const { buildPrecompileArgs } = require('../src/main/engine/precompile');
    const plan = buildPrecompileArgs({ adapter, settings, installed, gameExe, cacheDir: resolveCacheDir(settings) });
    console.log('\n计划：');
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  const res = await runPrecompile({ job, adapter, settings, installed, gameExe, repo });
  console.log('预编译结果：', JSON.stringify(res, null, 2));
}

async function main() {
  const [cmd, repo] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!cmd || !repo) {
    console.log('用法：node tools/test-engine.js <deploy|launch|preload> <owner/repo> [--dry] [--run]');
    process.exit(1);
  }
  if (cmd === 'deploy') await cmdDeploy(repo);
  else if (cmd === 'launch') await cmdLaunch(repo);
  else if (cmd === 'preload') await cmdPreload(repo);
  else throw new Error(`未知命令 ${cmd}`);
}

main().catch((err) => {
  console.error('失败：', err.message);
  process.exitCode = 1;
});
