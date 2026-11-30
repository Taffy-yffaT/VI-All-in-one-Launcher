// Live check: run the profile detector against every port installed on this
// machine and print what it learned. This is the "adapt everything at once"
// path end to end, minus the GUI.
//
//   node tools/detect-all.js            # detect + report
//   node tools/detect-all.js --save     # also write cache/profiles.json

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { detectProfile, effectiveAdapter, ProfileStore } = require('../src/main/engine/profile');
const { AdapterRegistry } = require('../src/main/adapters');
const { buildLaunch } = require('../src/main/engine/launch');

const DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'LauncherVI');
const SETTINGS = path.join(DATA_DIR, 'settings.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

(async () => {
  const settings = readJson(SETTINGS) || {};
  const installed = settings.installed || {};
  const registry = new AdapterRegistry({
    bundledFile: path.join(__dirname, '..', 'resources', 'adapters.json'),
    dataDir: DATA_DIR,
    log: () => {},
  });
  const profiles = new ProfileStore(path.join(DATA_DIR, 'cache', 'profiles.json'));
  const save = process.argv.includes('--save');

  const repos = Object.keys(installed);
  if (!repos.length) {
    console.log('没有已部署的端口，先部署一个再来。');
    return;
  }

  console.log(`探测 ${repos.length} 个已部署端口…\n`);
  const rows = [];
  for (const repo of repos) {
    const entry = installed[repo];
    if (!entry?.portDir || !fs.existsSync(entry.portDir)) {
      console.log(`- ${repo}: 目录不存在，跳过`);
      continue;
    }
    const adapter = registry.get(repo);
    const started = Date.now();
    let profile = null;
    try {
      profile = await detectProfile({ repo, portDir: entry.portDir, exe: entry.exe, adapter, deep: true });
    } catch (err) {
      console.log(`- ${repo}: 探测失败 ${err.message}`);
      continue;
    }
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    if (save) profiles.set(repo, profile);

    const eff = effectiveAdapter(adapter, profile);
    let preview = null;
    try {
      preview = buildLaunch({
        adapter: eff,
        settings: { ...settings, gameDir: settings.gameDir || 'G:\\GTA6' },
        installed: entry,
        gameExe: settings.gameExe || '',
      });
    } catch (err) {
      preview = { error: err.message };
    }

    rows.push({ repo, profile, eff, preview, elapsed });
    console.log(`\n=== ${repo}  (${elapsed}s)  置信度 ${Math.round(profile.confidence * 100)}%`);
    console.log(`  入口      ${profile.entry}${profile.probeTarget && profile.probeTarget !== profile.entry ? `  → ${profile.probeTarget}` : ''}`);
    console.log(`  前缀      ${profile.prefix || '(未识别)'}`);
    console.log(`  argv      ${JSON.stringify(profile.launch.argsTemplate)}`);
    console.log(`  Series S  ${JSON.stringify(profile.launch.seriesArgs || [])}`);
    console.log(`  缓存变量  ${JSON.stringify(profile.launch.cacheEnvKeys || [])}`);
    console.log(`  画面映射  ${JSON.stringify(profile.launch.envParams || {})}`);
    console.log(`  预编译    ${profile.preload ? JSON.stringify(profile.preload.argsTemplate) : '(无)'}`);
    if (preview) {
      console.log(`  预览 argv ${JSON.stringify(preview.args)}`);
      const envKeys = Object.keys(preview.env || {});
      if (envKeys.length) console.log(`  预览 env  ${envKeys.map((k) => `${k}=${preview.env[k]}`).join('  ')}`);
    }
    if (profile.evidence?.length) {
      console.log('  依据:');
      for (const e of profile.evidence) console.log(`    · ${e}`);
    }
  }

  if (save) console.log(`\n已写入 ${path.join(DATA_DIR, 'cache', 'profiles.json')}`);
  const strong = rows.filter((r) => r.profile.confidence >= 0.6).length;
  console.log(`\n汇总：${rows.length} 个端口，其中 ${strong} 个高置信度（≥60%），${rows.length - strong} 个需要人工确认。`);
})();
