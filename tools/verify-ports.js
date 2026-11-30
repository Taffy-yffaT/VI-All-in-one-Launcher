'use strict';
// Starts each of the ports the user reported broken, through the real launch
// engine (profile -> effectiveAdapter -> buildLaunch -> startPort), and reports
// what argv/env actually went out plus whether the process survived.
//
//   node tools/verify-ports.js [seconds] [repo ...]
//
// The point is not to play the game: it is to prove that the argv we send is one
// the port understands (no "unrecognized subcommand", no EINVAL) and that the
// game path reaches it one way or another.

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'LauncherVI');
const ROOT = path.join(__dirname, '..');

const { buildLaunch } = require('../src/main/engine/launch');
const { detectProfile, effectiveAdapter, ProfileStore } = require('../src/main/engine/profile');
const { AdapterRegistry } = require('../src/main/adapters');

const seconds = Number(process.argv[2] || 20);
const only = process.argv.slice(3);

const registry = new AdapterRegistry({
  bundledFile: path.join(ROOT, 'resources', 'adapters.json'),
  dataDir: DATA_DIR,
  log: () => {},
});

const settingsFile = path.join(DATA_DIR, 'settings.json');
const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
const store = new ProfileStore(path.join(DATA_DIR, 'cache', 'profiles.json'));

const targets = Object.values(settings.installed || {}).filter((e) => {
  if (!only.length) return true;
  return only.some((o) => String(e.repo).toLowerCase().includes(o.toLowerCase()));
});

function runOne(entry) {
  return new Promise(async (resolve) => {
    const repo = entry.repo;
    const portDir = path.resolve(DATA_DIR, entry.portDir || path.join('ports', String(repo).replace(/[\\/]/g, '_')));
    const out = { repo, portDir };
    try {
      const adapter = registry.get(repo);
      let profile = store.get(repo);
      if (!profile || Number(profile.version) !== 2) {
        profile = await detectProfile({ portDir, exe: entry.exe, adapter, repo, deep: true });
        store.set(repo, profile);
      }
      const eff = effectiveAdapter(adapter, profile);
      out.exe = eff?.launch?.exe || '';
      out.argsTemplate = JSON.stringify(eff?.launch?.argsTemplate || []);
      out.guiOnly = Boolean(eff?.launch?.guiOnly);
      out.corrected = eff?.launch?.detected?.corrected || '';
      out.confidence = profile?.confidence;

      const gameDir = settings.gameDir || '';
      const gameExe = settings.gameExe || '';
      const built = buildLaunch({
        adapter: eff,
        settings,
        installed: entry,
        gameExe,
        cacheDir: settings.precompile?.cacheDir || path.join(DATA_DIR, 'cache'),
      });
      out.args = built.args;
      out.envKeys = Object.keys(built.env || {});

      // Spawn for real, but detached from the launcher's job machinery: we only
      // care about "does it start or does it exit immediately".
      const { spawn } = require('node:child_process');
      const portExe = path.resolve(portDir, eff?.launch?.exe || entry.exe);
      const isScript = /\.(cmd|bat)$/i.test(portExe);
      const cmdLine = [`"${portExe}"`, ...built.args.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a))].join(' ');
      const child = isScript
        ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmdLine}"`], {
            cwd: path.dirname(portExe),
            env: { ...process.env, ...built.env },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsVerbatimArguments: true,
          })
        : spawn(portExe, built.args, {
            cwd: path.dirname(portExe),
            env: { ...process.env, ...built.env },
            stdio: ['ignore', 'pipe', 'pipe'],
          });

      let log = '';
      child.stdout.on('data', (d) => (log += d.toString()));
      child.stderr.on('data', (d) => (log += d.toString()));
      out.spawned = true;

      const done = (why) => {
        try {
          if (process.platform === 'win32') require('node:child_process').execSync(`taskkill /pid ${child.pid} /t /f`, { stdio: 'ignore' });
        } catch {
          /* already gone */
        }
        out.why = why;
        out.log = log.split(/\r?\n/).filter(Boolean).slice(0, 6).join(' | ').slice(0, 400);
        resolve(out);
      };
      child.on('error', (err) => {
        out.error = `${err.code || ''} ${err.message}`;
        done('spawn-error');
      });
      child.on('exit', (code) => {
        out.exitCode = code;
        out.survived = false;
        done('exited');
      });
      setTimeout(() => {
        if (out.exitCode === undefined) {
          out.survived = true;
          done('alive');
        }
      }, seconds * 1000);
    } catch (err) {
      out.error = err.message;
      resolve(out);
    }
  });
}

(async () => {
  console.log(`\n验证 ${targets.length} 个端口，每个运行 ${seconds} 秒\n`);
  const rows = [];
  for (const entry of targets) {
    const r = await runOne(entry);
    rows.push(r);
    const status = r.error ? 'ERR ' : r.survived ? 'OK  ' : `EXIT${r.exitCode} `;
    console.log(`${status} ${String(r.repo).padEnd(30)} ${r.argsTemplate}`);
    if (r.corrected) console.log(`      修正: ${r.corrected}`);
    if (r.args) console.log(`      argv: ${r.args.join(' ')}`);
    if (r.error) console.log(`      错误: ${r.error}`);
    if (r.log) console.log(`      输出: ${r.log}`);
  }
  const bad = rows.filter((r) => r.error || (!r.survived && r.exitCode !== 0));
  console.log(`\n结果：${rows.length - bad.length} 正常，${bad.length} 异常`);
  for (const b of bad) console.log(`  ✗ ${b.repo}: ${b.error || `exit ${b.exitCode}`} ${b.log || ''}`);
  process.exit(0);
})();
