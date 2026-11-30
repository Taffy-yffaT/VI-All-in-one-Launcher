'use strict';
/**
 * First-run seed.
 *
 * A fresh install has no `cache/` yet, so the very first window would show an
 * empty catalogue until the dashboard request finishes (and nothing at all when
 * the machine is offline or behind a broken proxy). We ship a snapshot of the
 * dashboard payload and the project icons inside the app, and copy them into the
 * data directory the first time the app starts.
 *
 * The seeded metadata is deliberately marked stale, so a networked start still
 * refreshes immediately — the snapshot is only a fallback.
 */
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./paths');

/** A fetchedAt far in the past: the cache never counts as fresh. */
const SEED_FETCHED_AT = '2020-01-01T00:00:00.000Z';

function copyIcons(fromDir, toDir, log) {
  let copied = 0;
  for (const name of fs.readdirSync(fromDir)) {
    const target = path.join(toDir, name);
    if (fs.existsSync(target)) continue;
    try {
      fs.copyFileSync(path.join(fromDir, name), target);
      copied += 1;
    } catch (err) {
      if (log) log(`seed: icon ${name} 复制失败 ${err.message}`);
    }
  }
  return copied;
}

/**
 * Copy the bundled snapshot into `cacheDir` for anything that is missing.
 * Existing files always win, so a real download is never clobbered.
 *
 * @returns {{dashboard:boolean, icons:number, skipped:boolean}}
 */
function seedCache({ seedDir, cacheDir, log = null }) {
  const result = { dashboard: false, icons: 0, skipped: false };
  if (!seedDir || !fs.existsSync(seedDir)) {
    result.skipped = true;
    return result;
  }
  ensureDir(cacheDir);

  const dashboardTarget = path.join(cacheDir, 'dashboard.json');
  const dashboardSeed = path.join(seedDir, 'dashboard.json');
  if (!fs.existsSync(dashboardTarget) && fs.existsSync(dashboardSeed)) {
    fs.copyFileSync(dashboardSeed, dashboardTarget);
    const meta = {
      etag: '',
      lastModified: '',
      fetchedAt: SEED_FETCHED_AT,
      url: '',
      seed: true,
    };
    fs.writeFileSync(path.join(cacheDir, 'dashboard.meta.json'), JSON.stringify(meta, null, 2), 'utf8');
    result.dashboard = true;
  }

  const iconsSeed = path.join(seedDir, 'icons');
  if (fs.existsSync(iconsSeed)) {
    result.icons = copyIcons(iconsSeed, ensureDir(path.join(cacheDir, 'icons')), log);
  }

  if (log && (result.dashboard || result.icons)) {
    log(`seed: 内置档案=${result.dashboard ? '已写入' : '跳过'} 图标=${result.icons}`);
  }
  return result;
}

module.exports = { seedCache, SEED_FETCHED_AT };
