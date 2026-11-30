'use strict';
/**
 * Build `resources/seed/` — the first-run snapshot that ships inside the app.
 *
 * The launcher needs the site dashboard before it can show any repository, and a
 * brand-new machine has neither network access nor a cache. Shipping a snapshot
 * means a fresh install opens with a populated catalogue and real project icons,
 * and a networked start still refreshes immediately (the seeded meta is marked
 * stale on purpose, see src/main/lib/seed.js).
 *
 *   node tools/build-seed.js                 # from %LOCALAPPDATA%\LauncherVI\cache
 *   node tools/build-seed.js <cacheDir>      # from an explicit cache directory
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'resources', 'seed');

function defaultCacheDir() {
  const base = process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local');
  return path.join(base, 'LauncherVI', 'cache');
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function main() {
  const cacheDir = path.resolve(process.argv[2] || defaultCacheDir());
  const dashboard = path.join(cacheDir, 'dashboard.json');
  if (!fs.existsSync(dashboard)) {
    console.error(`找不到 ${dashboard}，先启动一次启动器让它拉取站点档案`);
    process.exit(1);
  }

  const payload = JSON.parse(fs.readFileSync(dashboard, 'utf8'));
  const projects = (payload.projects || []).length;
  const runners = (payload.projects || []).filter((p) => p.type === 'runner').length;
  if (!projects) {
    console.error('dashboard.json 里没有 projects，拒绝生成空快照');
    process.exit(1);
  }

  rmrf(OUT);
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(dashboard, path.join(OUT, 'dashboard.json'));

  const iconsFrom = path.join(cacheDir, 'icons');
  const iconsTo = path.join(OUT, 'icons');
  fs.mkdirSync(iconsTo, { recursive: true });
  let icons = 0;
  if (fs.existsSync(iconsFrom)) {
    for (const name of fs.readdirSync(iconsFrom)) {
      const src = path.join(iconsFrom, name);
      if (!fs.statSync(src).isFile()) continue;
      fs.copyFileSync(src, path.join(iconsTo, name));
      icons += 1;
    }
  }

  const bytes = dirSize(OUT);
  console.log(
    `[seed] 写入 ${path.relative(ROOT, OUT)}：projects=${projects} runners=${runners} ` +
      `timeline=${(payload.timeline || []).length} icons=${icons} (${(bytes / 1024 / 1024).toFixed(2)} MB)`
  );
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

main();
