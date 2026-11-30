const path = require('path');
const fs = require('fs');
const os = require('os');

const DATA = path.join(process.env.LOCALAPPDATA || '', 'LauncherVI');
const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
const adapters = require('../resources/adapters.json');
const { effectiveAdapter } = require('../src/main/engine/profile');
const { buildLaunch } = require('../src/main/engine/launch');
const { buildPrecompileArgs } = require('../src/main/engine/precompile');

const store = {
  get: () => settings,
  installedList: () => Object.values(settings.installed || {}),
};

const profileFile = path.join(DATA, 'cache', 'profiles.json');
const profileDoc = fs.existsSync(profileFile) ? JSON.parse(fs.readFileSync(profileFile, 'utf8')) : {};
const profiles = profileDoc.profiles || profileDoc;

const repos = (process.argv[2] ? [process.argv[2]] : Object.keys(settings.installed || {}));
for (const repo of repos) {
  const raw = adapters.adapters.find((a) => a.repo.toLowerCase() === repo.toLowerCase());
  const entry = settings.installed?.[repo];
  if (!raw || !entry) { console.log(`skip ${repo}`); continue; }
  const prof = profiles[repo.toLowerCase()]?.profile || profiles[repo.toLowerCase()] || profiles[repo];
  const adapter = prof ? effectiveAdapter(raw, prof) : raw;
  const gameExe = settings.gameExe || 'G:\\GTA6\\game_scarlett_master.exe';
  const built = buildLaunch({ adapter, settings, installed: entry, gameExe, cacheDir: path.join(DATA, 'cache') });
  console.log(`\n=== ${repo}  (profile ${prof ? Math.round((prof.confidence || 0) * 100) + '%' : 'none'})`);
  console.log('  exe    ', path.basename(built.exe || adapter.launch?.exe || ''));
  console.log('  args   ', JSON.stringify(built.args));
  console.log('  env    ', JSON.stringify(built.env));
  if (built.notes?.length) console.log('  notes  ', JSON.stringify(built.notes));
  let pre = null;
  try {
    pre = buildPrecompileArgs({ adapter, settings, installed: entry, gameExe, cacheDir: path.join(DATA, 'cache'), repo });
  } catch (err) {
    pre = { error: err.message };
  }
  console.log('  preload', pre ? JSON.stringify(pre.error ? { error: pre.error } : { args: pre.args, env: pre.env }) : 'none');
}
