'use strict';
/**
 * Source checkouts ("clones").
 *
 * A few ports ship only a shell — AnyXboxX publishes a single
 * anyxboxx-launcher.exe and expects to sit inside its own git checkout, where
 * it builds and starts the real engine. Dropping the shell into a port folder
 * therefore cannot work, and the port says so in its own words:
 *
 *   "AnyXboxX folder not found. Put anyxboxx-launcher.exe inside your AnyXboxX
 *    clone, or choose the clone folder in Setup → AnyXboxX folder."
 *
 * This module turns that requirement into something the launcher can satisfy:
 * a clone is recognised by a marker file, found either next to the port, in a
 * folder the user picked, or extracted from an archive the user picked, and it
 * is handed to the port through the environment variable it documents
 * (ANYXBOXX_REPO).
 */
const fs = require('fs');
const path = require('path');
const { ensureDir, slugify } = require('../lib/paths');
const { extract } = require('../lib/fsx');

/**
 * What a port needs around it. Keyed by lowercase repo; an adapter may also
 * declare the same shape inline as `adapter.clone`.
 */
const CLONE_REQUIREMENTS = {
  'loopersalty/anyxboxx': {
    marker: 'third_party/victory/Cargo.toml',
    env: 'ANYXBOXX_REPO',
    label: 'AnyXboxX clone',
    url: 'https://github.com/LooperSalty/AnyXboxX',
    notes:
      'AnyXboxX 只发布启动器外壳，真正的引擎要从 clone 里现场编译（需要 Rust 与 MSVC 生成工具）。' +
      '选定 clone 目录后，启动器会用 ANYXBOXX_REPO 告诉它仓库在哪。',
    // The checkout usually already carries a built engine (cargo target dir).
    // Starting that directly skips the shell's PLAY button entirely.
    engine: {
      paths: [
        'third_party/victory/target/release/victory.exe',
        'third_party/victory/target/debug/victory.exe',
        'target/release/anyxboxx.exe',
        'target/release/victory.exe',
      ],
      argsTemplate: ['run', '{gameExe}', '--execute'],
      note: 'AnyXboxX clone 里的预编译引擎',
    },
  },
};

/** The clone requirement for a repo, or null when the port needs no checkout. */
function cloneRequirement(repo, adapter) {
  const key = String(repo || '').toLowerCase();
  const declared = adapter?.clone;
  if (declared && (declared.marker || declared.env)) {
    return {
      marker: String(declared.marker || ''),
      env: String(declared.env || ''),
      label: declared.label || `${repo} clone`,
      url: declared.url || `https://github.com/${repo}`,
      notes: declared.notes || '',
    };
  }
  return CLONE_REQUIREMENTS[key] || null;
}

function markerPath(dir, marker) {
  return path.join(dir, ...String(marker || '').split(/[\\/]+/).filter(Boolean));
}

/**
 * The checkout root under (or above) `dir`, or '' when the marker is absent.
 * Archive extraction usually leaves one wrapper folder, so one level down is
 * checked too — that is how "anyxboxx/third_party/victory/Cargo.toml" is found.
 */
function resolveRoot(dir, marker) {
  if (!dir || !marker) return '';
  const probe = (candidate) => (candidate && fs.existsSync(markerPath(candidate, marker)) ? candidate : '');
  const direct = probe(dir);
  if (direct) return direct;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const nested = probe(path.join(dir, entry.name));
    if (nested) return nested;
  }
  // Walking up matters when the user points at a subfolder of their checkout.
  let cursor = path.dirname(path.resolve(dir));
  for (let i = 0; i < 3; i += 1) {
    const found = probe(cursor);
    if (found) return found;
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  return '';
}

/** Where launcher-managed checkouts live. */
function clonesDir(dataDir) {
  return path.join(dataDir, 'clones');
}

/**
 * Locate the checkout for a repo.
 * Order: the folder the user picked, the port folder itself, a managed copy.
 * @returns {{ok:boolean, dir:string, marker:string, env:string, source:string, requirement:object}}
 */
function findClone({ repo, adapter, portDir, settings }) {
  const requirement = cloneRequirement(repo, adapter);
  const empty = { ok: false, dir: '', marker: requirement?.marker || '', env: requirement?.env || '', source: '', requirement };
  if (!requirement?.marker) return empty;
  const picked = settings?.clones?.[repo]?.dir || '';
  if (picked) {
    const root = resolveRoot(picked, requirement.marker);
    if (root) return { ...empty, ok: true, dir: root, source: 'settings' };
  }
  if (portDir) {
    const root = resolveRoot(portDir, requirement.marker);
    if (root) return { ...empty, ok: true, dir: root, source: 'port' };
  }
  const managed = path.join(clonesDir(settings?.dataDir || ''), slugify(repo));
  if (settings?.dataDir) {
    const root = resolveRoot(managed, requirement.marker);
    if (root) return { ...empty, ok: true, dir: root, source: 'managed' };
  }
  return empty;
}

/** Environment overrides that point a port at its checkout. */
function cloneEnv({ repo, adapter, portDir, settings }) {
  const found = findClone({ repo, adapter, portDir, settings });
  if (!found.ok || !found.env) return {};
  return { [found.env]: found.dir };
}

/**
 * Remember a checkout the user picked (validated: the marker must be there).
 */
function rememberClone({ repo, dir, settings, source = 'picked' }) {
  const root = resolveRoot(dir, cloneRequirement(repo, null)?.marker || '');
  return root;
}

/**
 * Extract a user-picked archive into the managed clones folder and return the
 * checkout root inside it.
 */
async function extractClone({ repo, archive, dataDir, adapter, onData }) {
  const requirement = cloneRequirement(repo, adapter);
  if (!requirement?.marker) return { ok: false, error: '该仓库不需要 clone 目录' };
  if (!archive || !fs.existsSync(archive)) return { ok: false, error: '压缩包不存在' };
  if (!/\.zip$/i.test(archive)) return { ok: false, error: '目前只支持 zip 压缩包，请手动解压后选择文件夹' };
  const target = ensureDir(path.join(clonesDir(dataDir), slugify(repo)));
  const res = await extract(archive, target, { onData });
  if (!res.ok) return { ok: false, error: `解压失败：${res.output || '未知错误'}` };
  const root = resolveRoot(target, requirement.marker);
  if (!root) {
    return {
      ok: false,
      error: `解压完成，但目录里没有 ${requirement.marker}，这不是 ${requirement.label}`,
      dir: target,
    };
  }
  return { ok: true, dir: root, extractedTo: target };
}

/**
 * A prebuilt engine inside the checkout, when there is one.
 *
 * AnyXboxX ships a shell whose only job is to build and start
 * `third_party/victory`. When the checkout already holds that build we can
 * start it ourselves: no window, no PLAY button, same engine.
 *
 * @returns {{ok:boolean, exe?:string, argsTemplate?:string[], note?:string, dir?:string, reason?:string}|null}
 */
function cloneEngine({ repo, adapter, portDir, settings }) {
  const requirement = cloneRequirement(repo, adapter);
  const engine = requirement?.engine;
  if (!engine) return null;
  const found = findClone({ repo, adapter, portDir, settings });
  if (!found.ok) return null;
  for (const rel of engine.paths || []) {
    const abs = path.join(found.dir, ...String(rel).split(/[\\/]+/).filter(Boolean));
    if (fs.existsSync(abs)) {
      return {
        ok: true,
        exe: abs,
        argsTemplate: engine.argsTemplate || ['{gameExe}'],
        note: engine.note || `${requirement.label} 里的预编译引擎`,
        dir: found.dir,
      };
    }
  }
  return {
    ok: false,
    dir: found.dir,
    reason: `clone 里还没有预编译引擎（${(engine.paths || []).join(' / ')}），需要在里面构建一次`,
  };
}

/** A renderer-safe view of the checkout situation. */
function cloneStatus({ repo, adapter, portDir, settings }) {
  const requirement = cloneRequirement(repo, adapter);
  if (!requirement) return { needed: false };
  const found = findClone({ repo, adapter, portDir, settings });
  const picked = settings?.clones?.[repo] || null;
  const engine = found.ok ? cloneEngine({ repo, adapter, portDir, settings }) : null;
  return {
    needed: true,
    ok: found.ok,
    engine: engine
      ? { ok: Boolean(engine.ok), exe: engine.exe || '', note: engine.note || '', reason: engine.reason || '' }
      : null,
    dir: found.dir,
    source: found.source,
    marker: requirement.marker,
    env: requirement.env,
    label: requirement.label,
    url: requirement.url,
    notes: requirement.notes,
    picked: picked?.dir || '',
    managed: settings?.dataDir ? path.join(clonesDir(settings.dataDir), slugify(repo)) : '',
  };
}

module.exports = {
  CLONE_REQUIREMENTS,
  cloneRequirement,
  cloneEngine,
  resolveRoot,
  findClone,
  cloneEnv,
  rememberClone,
  extractClone,
  cloneStatus,
  clonesDir,
};
