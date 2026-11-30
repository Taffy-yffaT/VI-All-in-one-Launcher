'use strict';
/**
 * Tests for the source-checkout (clone) support.
 *
 * AnyXboxX ships a single launcher exe and expects to sit inside its own
 * checkout; these tests cover recognising that checkout, finding it in each of
 * the three places it can live, and remembering a folder the user picked.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const {
  cloneRequirement,
  resolveRoot,
  findClone,
  cloneEnv,
  cloneEngine,
  rememberClone,
  cloneStatus,
  CLONE_REQUIREMENTS,
} = require('../src/main/engine/clones');

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lv-clone-'));
const MARKER = 'third_party/victory/Cargo.toml';

function makeClone(dir) {
  fs.mkdirSync(path.join(dir, 'third_party', 'victory'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'third_party', 'victory', 'Cargo.toml'), '[workspace]\n');
  fs.writeFileSync(path.join(dir, 'anyxboxx-launcher.exe'), 'stub');
  return dir;
}

const REPO = 'LooperSalty/AnyXboxX';

test('AnyXboxX declares a clone requirement', () => {
  const req = cloneRequirement(REPO, null);
  assert.ok(req, 'requirement should exist');
  assert.strictEqual(req.marker, MARKER);
  assert.strictEqual(req.env, 'ANYXBOXX_REPO');
});

test('a normal repo needs no clone', () => {
  assert.strictEqual(cloneRequirement('trustno1-coder/VIctory-NVIDIA', null), null);
  assert.strictEqual(cloneRequirement('ProjectLeonidaL/leonida', null), null);
});

test('an adapter can declare its own clone requirement', () => {
  const req = cloneRequirement('someone/else', { clone: { marker: 'repo.toml', env: 'X_REPO' } });
  assert.ok(req);
  assert.strictEqual(req.marker, 'repo.toml');
  assert.strictEqual(req.env, 'X_REPO');
});

test('the marker is found in the folder itself', () => {
  const dir = makeClone(path.join(TMP, 'direct'));
  assert.strictEqual(resolveRoot(dir, MARKER), dir);
});

test('the marker is found one wrapper folder down', () => {
  const wrapper = path.join(TMP, 'wrapper');
  const dir = makeClone(path.join(wrapper, 'anyxboxx'));
  assert.strictEqual(resolveRoot(wrapper, MARKER), dir);
});

test('the marker is found by walking up from a subfolder', () => {
  const dir = makeClone(path.join(TMP, 'up'));
  const deep = path.join(dir, 'third_party');
  assert.strictEqual(resolveRoot(deep, MARKER), dir);
});

test('a folder without the marker is rejected', () => {
  const empty = path.join(TMP, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  assert.strictEqual(resolveRoot(empty, MARKER), '');
});

test('a picked folder wins over the port folder', () => {
  const portDir = makeClone(path.join(TMP, 'port'));
  const picked = makeClone(path.join(TMP, 'picked'));
  const found = findClone({
    repo: REPO,
    adapter: null,
    portDir,
    settings: { clones: { [REPO]: { dir: picked } } },
  });
  assert.strictEqual(found.ok, true);
  assert.strictEqual(found.source, 'settings');
  assert.strictEqual(found.dir, picked);
});

test('the port folder is used when nothing was picked', () => {
  const portDir = makeClone(path.join(TMP, 'port2'));
  const found = findClone({ repo: REPO, adapter: null, portDir, settings: {} });
  assert.strictEqual(found.ok, true);
  assert.strictEqual(found.source, 'port');
});

test('a managed copy under <data>/clones is used as the last resort', () => {
  const dataDir = path.join(TMP, 'data');
  const managed = makeClone(path.join(dataDir, 'clones', 'loopersalty-anyxboxx'));
  const found = findClone({ repo: REPO, adapter: null, portDir: '', settings: { dataDir } });
  assert.strictEqual(found.ok, true);
  assert.strictEqual(found.source, 'managed');
  assert.strictEqual(found.dir, managed);
});

test('cloneEnv points the port at its checkout', () => {
  const portDir = makeClone(path.join(TMP, 'port3'));
  const env = cloneEnv({ repo: REPO, adapter: null, portDir, settings: {} });
  assert.deepStrictEqual(env, { ANYXBOXX_REPO: portDir });
});

test('cloneEnv is empty for a port that needs no checkout', () => {
  const env = cloneEnv({ repo: 'trustno1-coder/VIctory-NVIDIA', adapter: null, portDir: TMP, settings: {} });
  assert.deepStrictEqual(env, {});
});

test('cloneEnv is empty when the checkout is missing', () => {
  const env = cloneEnv({ repo: REPO, adapter: null, portDir: path.join(TMP, 'nowhere'), settings: {} });
  assert.deepStrictEqual(env, {});
});

test('rememberClone accepts a folder holding the marker', () => {
  const dir = makeClone(path.join(TMP, 'remember'));
  assert.strictEqual(rememberClone({ repo: REPO, dir, settings: {} }), dir);
});

test('rememberClone rejects a folder without the marker', () => {
  const empty = path.join(TMP, 'remember-empty');
  fs.mkdirSync(empty, { recursive: true });
  assert.strictEqual(rememberClone({ repo: REPO, dir: empty, settings: {} }), '');
});

test('cloneStatus reports what the UI needs', () => {
  const portDir = makeClone(path.join(TMP, 'status'));
  const status = cloneStatus({ repo: REPO, adapter: null, portDir, settings: { dataDir: TMP } });
  assert.strictEqual(status.needed, true);
  assert.strictEqual(status.ok, true);
  assert.strictEqual(status.marker, MARKER);
  assert.strictEqual(status.env, 'ANYXBOXX_REPO');
  assert.ok(status.label.includes('AnyXboxX'));
});

test('cloneStatus marks a missing checkout as not ok', () => {
  const status = cloneStatus({ repo: REPO, adapter: null, portDir: path.join(TMP, 'missing'), settings: { dataDir: TMP } });
  assert.strictEqual(status.needed, true);
  assert.strictEqual(status.ok, false);
});

test('cloneStatus is quiet for ports that need nothing', () => {
  const status = cloneStatus({ repo: 'sammwyy/xvalkyrie', adapter: null, portDir: TMP, settings: {} });
  assert.strictEqual(status.needed, false);
});

test('the requirement table only lists ports that really need a checkout', () => {
  const keys = Object.keys(CLONE_REQUIREMENTS);
  assert.ok(keys.includes('loopersalty/anyxboxx'));
  for (const key of keys) {
    assert.ok(CLONE_REQUIREMENTS[key].marker, `${key} needs a marker`);
    assert.ok(CLONE_REQUIREMENTS[key].env, `${key} needs an env name`);
  }
});

// --- prebuilt engine inside the checkout -----------------------------------
// AnyXboxX's shell only exists to build and start third_party/victory. When the
// checkout already holds that build, the launcher can start it directly and the
// user never has to click the shell's (unclickable from outside) PLAY button.
function makeEngineClone(dir, withEngine) {
  fs.mkdirSync(path.join(dir, 'third_party', 'victory', 'target', 'release'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'third_party', 'victory', 'Cargo.toml'), '[package]\nname = "victory"\n');
  if (withEngine) fs.writeFileSync(path.join(dir, 'third_party', 'victory', 'target', 'release', 'victory.exe'), 'MZ');
  return dir;
}

test('cloneEngine says why a checkout without a build cannot start', () => {
  const dir = makeEngineClone(path.join(TMP, 'engine-empty'), false);
  const got = cloneEngine({ repo: REPO, adapter: null, portDir: dir, settings: { dataDir: TMP } });
  assert.strictEqual(got.ok, false);
  assert.ok(/预编译引擎/.test(got.reason));
});

test('cloneEngine finds the engine a checkout already built', () => {
  const dir = makeEngineClone(path.join(TMP, 'engine-built'), true);
  const got = cloneEngine({ repo: REPO, adapter: null, portDir: dir, settings: { dataDir: TMP } });
  assert.strictEqual(got.ok, true);
  assert.ok(got.exe.endsWith(path.join('target', 'release', 'victory.exe')));
});

test('cloneEngine starts the title rather than the shell', () => {
  const dir = makeEngineClone(path.join(TMP, 'engine-args'), true);
  const got = cloneEngine({ repo: REPO, adapter: null, portDir: dir, settings: { dataDir: TMP } });
  assert.deepStrictEqual(got.argsTemplate, ['run', '{gameExe}', '--execute']);
});

test('cloneEngine stays out of ports that need no checkout', () => {
  const dir = makeEngineClone(path.join(TMP, 'engine-other'), true);
  assert.strictEqual(cloneEngine({ repo: 'trustno1-coder/VIctory-NVIDIA', adapter: null, portDir: dir, settings: { dataDir: TMP } }), null);
});

test('cloneStatus carries the engine so the UI can explain it', () => {
  const dir = makeEngineClone(path.join(TMP, 'engine-status'), true);
  const status = cloneStatus({ repo: REPO, adapter: null, portDir: dir, settings: { dataDir: TMP } });
  assert.strictEqual(status.engine.ok, true);
  assert.ok(status.engine.exe.endsWith('victory.exe'));
});

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log(`  ok   ${r.name}`);
  else console.log(`  FAIL ${r.name}\n       ${r.error}`);
}
console.log(`\nclone tests: ${results.length - failed.length} passed, ${failed.length} failed`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exit(failed.length ? 1 : 0);
