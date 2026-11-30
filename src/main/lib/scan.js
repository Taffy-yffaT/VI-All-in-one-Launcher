'use strict';
/**
 * Shallow game-folder discovery.
 *
 * The user's dump can live anywhere, but it is nearly always a folder named
 * after the game a couple of levels below a drive root. This walks each fixed
 * drive to a small depth looking for game_scarlett_master.exe, with hard caps
 * so it stays fast and never touches network drives.
 */
const fs = require('fs');
const path = require('path');

const GAME_EXE = 'game_scarlett_master.exe';
const NAME_HINT = /gta|scarlett|americas|leonida|vi\b/i;

/** Fixed local drives, e.g. ['C:\\','D:\\']. */
function localDrives() {
  const out = [];
  if (process.platform !== 'win32') return out;
  for (let i = 65; i <= 90; i += 1) {
    const root = `${String.fromCharCode(i)}:\\`;
    try {
      if (fs.existsSync(root)) out.push(root);
    } catch {
      /* skip */
    }
  }
  return out;
}

/**
 * @param {object} opts
 * @param {number} [opts.maxDepth=2]  directory levels below a drive root
 * @param {number} [opts.maxDirs=6000] hard cap on visited directories
 * @param {number} [opts.timeoutMs=20000]
 * @returns {{found: string[], visited: number, timedOut: boolean}}
 */
function findGameDirs({ maxDepth = 2, maxDirs = 6000, timeoutMs = 20000, onProgress } = {}) {
  const found = [];
  const started = Date.now();
  let visited = 0;
  let timedOut = false;
  const queue = [];

  for (const drive of localDrives()) {
    let entries = [];
    try {
      entries = fs.readdirSync(drive, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Skip the obvious noise so a full C: walk does not stall.
      if (/^\$|windows|program files|programdata|recovery|perflogs|system volume/i.test(entry.name)) continue;
      queue.push({ dir: path.join(drive, entry.name), depth: 1 });
    }
  }

  while (queue.length) {
    if (Date.now() - started > timeoutMs || visited >= maxDirs) {
      timedOut = true;
      break;
    }
    const { dir, depth } = queue.shift();
    visited += 1;
    onProgress?.({ visited, queued: queue.length, dir });
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    if (entries.some((e) => e.isFile() && e.name.toLowerCase() === GAME_EXE)) {
      found.push(dir);
      continue;
    }
    if (depth >= maxDepth) continue;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (/node_modules|\.git|windows|program files|programdata|appdata|\$recycle/i.test(entry.name)) continue;
      queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }

  return { found, visited, timedOut };
}

/**
 * Cheap guess from an already known install: VIctory keeps its target in
 * victory.toml, so a previously used port can tell us where the dump lives.
 */
function readVictoryToml(dir) {
  const file = path.join(dir, 'victory.toml');
  try {
    const text = fs.readFileSync(file, 'utf8');
    const m = /^\s*game_dir\s*=\s*['"](.+?)['"]/m.exec(text);
    if (!m) return '';
    const target = m[1].replace(/\\\\/g, '\\');
    return fs.existsSync(target) ? target : '';
  } catch {
    return '';
  }
}

module.exports = { findGameDirs, readVictoryToml, localDrives, GAME_EXE };
