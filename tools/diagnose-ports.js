/**
 * Diagnose every installed port against the launch command the launcher would
 * actually run: does the exe exist, does it accept the declared subcommand, and
 * can Node even spawn it (the .cmd/.bat EINVAL trap)?
 *
 *   node tools/diagnose-ports.js
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const DATA = path.join(process.env.LOCALAPPDATA || '', 'LauncherVI');
const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
const adapters = require('../resources/adapters.json');
const { buildLaunch } = require('../src/main/engine/launch');

const SCRIPT_RE = /\.(cmd|bat)$/i;

function probe(exe, args, cwd) {
  const res = spawnSync(exe, args, { cwd, timeout: 12000, windowsHide: true, encoding: 'utf8' });
  return {
    error: res.error?.code || '',
    status: res.status,
    text: `${res.stdout || ''}${res.stderr || ''}`.slice(0, 4000),
  };
}

const rows = [];
for (const [repo, entry] of Object.entries(settings.installed || {})) {
  const adapter = adapters.adapters.find((a) => a.repo.toLowerCase() === repo.toLowerCase());
  const portDir = entry.portDir;
  const exeAbs = path.join(portDir, entry.exe || '');
  const row = { repo, exe: entry.exe, exists: fs.existsSync(exeAbs), problems: [] };

  if (!row.exists) row.problems.push('入口文件不存在');
  if (SCRIPT_RE.test(entry.exe || '')) row.problems.push('.cmd/.bat 入口：Node spawn 会 EINVAL，必须经 cmd.exe /c');

  if (row.exists && !SCRIPT_RE.test(entry.exe)) {
    const help = probe(exeAbs, ['--help'], portDir);
    const commands = [...help.text.matchAll(/^\s{2}([a-z][\w-]*)\s{2,}/gm)].map((m) => m[1]);
    row.commands = commands.slice(0, 24);
    if (help.error) row.problems.push(`--help 探测失败：${help.error}`);

    // What would the launcher actually run?
    const built = buildLaunch({
      adapter,
      settings,
      installed: entry,
      gameExe: settings.gameExe || 'G:\\GTA6\\game_scarlett_master.exe',
      cacheDir: path.join(DATA, 'cache'),
    });
    const first = built.args[0];
    row.args = built.args;
    if (first && !first.startsWith('-') && commands.length && !commands.includes(first)) {
      row.problems.push(`声明子命令 "${first}" 不存在（实际有：${commands.slice(0, 8).join(', ')}…）`);
    }
  }

  rows.push(row);
}

for (const r of rows) {
  const flag = r.problems.length ? '✗' : '✓';
  console.log(`\n${flag} ${r.repo}`);
  console.log(`   入口 ${r.exe}${r.exists ? '' : '  (缺失)'}`);
  if (r.args) console.log(`   argv ${JSON.stringify(r.args).slice(0, 160)}`);
  if (r.commands?.length) console.log(`   子命令 ${r.commands.join(' ')}`);
  for (const p of r.problems) console.log(`   ⚠ ${p}`);
}

const bad = rows.filter((r) => r.problems.length);
console.log(`\n${rows.length - bad.length}/${rows.length} 个端口无明显问题`);
process.exit(0);
