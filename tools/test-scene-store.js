'use strict';
/**
 * Offline checks for the `we-scene://` bridge: URL shapes, path traversal
 * guards, the local-assets handshake and project file serving.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SceneStore } = require('../src/main/scene-store');

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ok  ${name}`);
};

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-store-'));
  const project = path.join(tmp, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'project.json'), '{"type":"scene","file":"scene.json"}');
  fs.writeFileSync(path.join(project, 'scene.pkg'), Buffer.alloc(64, 7));
  fs.writeFileSync(path.join(project, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const assets = path.join(tmp, 'assets');
  fs.mkdirSync(path.join(assets, 'materials', 'util'), { recursive: true });
  fs.mkdirSync(path.join(assets, 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(assets, 'materials', 'util', 'noise.tex'), Buffer.alloc(8));
  fs.writeFileSync(path.join(assets, 'fonts', 'ui.ttf'), Buffer.alloc(8));

  const staticRoot = path.join(__dirname, '..', 'resources', 'wallpaper-scene');
  const store = new SceneStore({ staticRoot, assetsDir: assets });

  // --- token / URL shape ---
  const token = store.tokenFor(project);
  assert.match(token, /^[0-9a-f]{20}$/);
  ok('token is a stable 20-hex digest');
  assert.strictEqual(store.tokenFor(project), token);
  ok('token is stable across calls');
  assert.strictEqual(store.tokenFor(path.join(tmp, 'nope')), '');
  ok('missing folder yields no token');

  const base = store.projectUrl(project);
  assert.strictEqual(base, `we-scene://local/project/${token}`);
  ok('projectUrl is we-scene://local/project/<token>');

  const sceneUrl = new URL(store.sceneUrl({ dir: project, fps: 24 }));
  assert.strictEqual(sceneUrl.pathname, '/scene.html');
  assert.strictEqual(sceneUrl.searchParams.get('type'), 'scene');
  assert.strictEqual(sceneUrl.searchParams.get('fps'), '24');
  assert.strictEqual(sceneUrl.searchParams.get('localAssets'), '1');
  ok('sceneUrl carries base/type/fit/fps/localAssets');

  // --- page + engine ---
  const page = await store.handle(new Request('we-scene://local/scene.html'));
  assert.strictEqual(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('webwallgl.global.min.js'));
  ok('scene.html serves our adapter page');

  const engine = await store.handle(new Request('we-scene://local/engine/webwallgl.global.min.js'));
  assert.strictEqual(engine.status, 200);
  assert.ok((await engine.text()).includes('WebWallGL'));
  ok('engine bundle is served from the same origin');

  const traversal = await store.handle(new Request('we-scene://local/../../package.json'));
  assert.notStrictEqual(traversal.status, 200);
  ok('path traversal is rejected');

  // --- project files (what httpSource() fetches) ---
  const pj = await store.handle(new Request(`${base}/project.json`));
  assert.strictEqual(pj.status, 200);
  assert.strictEqual((await pj.json()).type, 'scene');
  ok('project.json is served for httpSource()');

  const pkg = await store.handle(new Request(`${base}/scene.pkg`));
  assert.strictEqual(pkg.status, 200);
  assert.strictEqual((await pkg.arrayBuffer()).byteLength, 64);
  ok('scene.pkg is served for httpSource()');

  const escape = await store.handle(new Request(`${base}/../settings.json`));
  assert.notStrictEqual(escape.status, 200);
  ok('project traversal is rejected');

  const unknown = await store.handle(new Request('we-scene://local/project/deadbeef/project.json'));
  assert.strictEqual(unknown.status, 404);
  ok('unknown token is 404');

  // --- local assets handshake ---
  const roots = await store.handle(new Request('we-scene://local/api/local-assets'));
  assert.strictEqual(roots.status, 200);
  const rootsJson = await roots.json();
  assert.strictEqual(rootsJson.ok, true);
  assert.strictEqual(rootsJson.roots[0].id, 'we-assets');
  ok('local-assets root handshake');

  const index = await store.handle(new Request('we-scene://local/api/local-assets/we-assets/materials/index.json'));
  const names = (await index.json()).names;
  assert.deepStrictEqual(names, ['util/noise']);
  ok('materials index lists tex names without extension');

  const tex = await store.handle(new Request('we-scene://local/api/local-assets/we-assets/materials/util/noise.tex'));
  assert.strictEqual(tex.status, 200);
  ok('material tex is served');

  const font = await store.handle(new Request('we-scene://local/api/local-assets/we-assets/fonts/ui.ttf'));
  assert.strictEqual(font.status, 200);
  ok('font is served');

  const noAssets = new SceneStore({ staticRoot, assetsDir: path.join(tmp, 'missing') });
  assert.strictEqual(noAssets.assetsDir, '');
  const emptyRoots = await noAssets.handle(new Request('we-scene://local/api/local-assets'));
  assert.strictEqual((await emptyRoots.json()).ok, false);
  ok('missing assets folder degrades to ok:false');

  // --- diagnostics sink ---
  const diag = await store.handle(new Request('we-scene://local/diag?msg=hello'));
  assert.strictEqual(diag.status, 200);
  ok('diag endpoint accepts page messages');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n全部通过（${passed} 项）`);
}

main().catch((err) => {
  console.error('FAILED', err);
  process.exit(1);
});
