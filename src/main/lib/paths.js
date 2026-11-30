'use strict';
/**
 * Path resolution shared by the main process and the engines.
 * Engines never import electron; they receive explicit directories, so this
 * module only helps the main process build those directories.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');

function defaultDataDir() {
  const override = process.env.LAUNCHER_VI_DATA;
  if (override && override.trim()) return path.resolve(override.trim());
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'LauncherVI');
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  return dir;
}

/** Turn "owner/name" into a filesystem safe folder name. */
function repoSegment(repo) {
  return String(repo || 'unknown')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 96);
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'port';
}

module.exports = { defaultDataDir, ensureDir, repoSegment, slugify };
