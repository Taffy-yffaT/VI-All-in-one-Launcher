'use strict';
/**
 * Wallpaper Engine integration test (no Electron, no network).
 *
 *   node tools/test-wallpaper-engine.js
 *
 * Verifies Steam library discovery, project.json parsing, current-wallpaper
 * resolution from config.json, video/scene classification and the we-media://
 * allow-list. Skips gracefully on machines without Wallpaper Engine.
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { WallpaperEngine, parseLibraryFolders, steamRoots, isVideo } = require('../src/main/wallpaper-engine');
const { MediaStore, mimeFor } = require('../src/main/media');

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
  }
}

console.log('=== 1. libraryfolders.vdf parsing ===');
check('parses path entries', () => {
  const vdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"E:\\\\SteamLibrary"\n\t}\n}`;
  const libs = parseLibraryFolders(vdf);
  assert.deepStrictEqual(libs, ['C:\\Program Files (x86)\\Steam', 'E:\\SteamLibrary']);
});
check('ignores junk', () => {
  assert.deepStrictEqual(parseLibraryFolders('nothing here'), []);
});

console.log('=== 2. mime + classification ===');
check('video extensions', () => {
  for (const ext of ['a.mp4', 'b.WEBM', 'c.mkv', 'd.mov']) assert.ok(isVideo(ext), ext);
  for (const ext of ['a.jpg', 'b.png', 'c.pkg']) assert.ok(!isVideo(ext), ext);
});
check('mimeFor', () => {
  assert.strictEqual(mimeFor('x.mp4'), 'video/mp4');
  assert.strictEqual(mimeFor('x.JPG'), 'image/jpeg');
  assert.strictEqual(mimeFor('x.pkg'), 'application/octet-stream');
});

console.log('=== 3. media allow-list ===');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'we-media-'));
const sample = path.join(tmp, 'sample.mp4');
fs.writeFileSync(sample, Buffer.alloc(2048, 7));
const media = new MediaStore({ log: () => {} });
const url = media.urlFor(sample);
check('urlFor produces we-media url', () => {
  assert.ok(url.startsWith('we-media://local/'), url);
  assert.ok(/\.mp4$/.test(url), url);
});
check('resolve round-trips', () => {
  assert.strictEqual(media.resolve(url), path.resolve(sample));
});
check('unknown token refused', () => {
  assert.strictEqual(media.resolve('we-media://local/deadbeef.mp4'), '');
  assert.strictEqual(media.resolve('file:///C:/Windows/win.ini'), '');
});
check('urlFor missing file returns empty', () => {
  assert.strictEqual(media.urlFor(path.join(tmp, 'nope.mp4')), '');
});
check('urlFor non-media returns empty', () => {
  const txt = path.join(tmp, 'a.txt');
  fs.writeFileSync(txt, 'hi');
  assert.strictEqual(media.urlFor(txt), '');
});

console.log('=== 4. engine detection ===');
const engine = new WallpaperEngine({ log: () => {}, media });
const info = engine.detect();
console.log(`  installed=${info.installed} roots=${info.workshopRoots.length} user=${info.user}`);
for (const root of info.workshopRoots) console.log(`  root ${root}`);

if (!info.installed || !info.workshopRoots.length) {
  console.log('  (Wallpaper Engine not installed here — skipping library checks)');
} else {
  console.log('=== 5. library scan ===');
  const items = engine.library({ limit: 0, force: true });
  console.log(`  projects=${items.length} dynamic=${items.filter((i) => i.dynamic).length}`);
  check('library is non-empty', () => assert.ok(items.length > 0));
  check('every item has an id and a title', () => {
    for (const it of items) {
      assert.ok(it.id, 'missing id');
      assert.ok(typeof it.title === 'string' && it.title.length > 0, `missing title for ${it.id}`);
    }
  });
  check('every item resolves to something renderable', () => {
    for (const it of items) {
      const r = engine.resolve(it);
      assert.ok(r, `unresolvable ${it.id}`);
      assert.ok(fs.existsSync(r.file), `missing file for ${it.id}: ${r.file}`);
      // Scene / web projects have no single media file: the launcher renders
      // them with webwallgl from the project folder instead.
      if (r.kind === 'scene' || r.kind === 'web') {
        assert.ok(r.dir && fs.existsSync(r.dir), `missing project dir for ${it.id}`);
        assert.ok(r.file && /\.(pkg|json)$/i.test(r.file), `bad scene entry for ${it.id}: ${r.file}`);
      } else {
        assert.ok(r.kind === 'video' || r.kind === 'image', `bad kind ${r.kind}`);
      }
    }
  });
  check('decorate adds thumb urls', () => {
    const decorated = engine.decorate(items.slice(0, 3));
    for (const it of decorated) {
      if (it.previewPath) assert.ok(it.thumbUrl.startsWith('we-media://'), it.id);
      if (it.dynamic) assert.ok(it.mediaUrl.startsWith('we-media://'), it.id);
    }
  });
  const videos = items.filter((i) => i.dynamic);
  if (videos.length) {
    check('video wallpapers expose a streamable url', () => {
      const v = engine.decorate([videos[0]])[0];
      assert.strictEqual(v.mediaUrl.startsWith('we-media://local/'), true);
      assert.strictEqual(media.resolve(v.mediaUrl), path.resolve(videos[0].mainPath));
    });
  }
  console.log('=== 6. current wallpaper ===');
  const current = engine.current();
  console.log(`  current=${current.length}`);
  for (const c of current) console.log(`    ${c.monitor}: ${c.title} (${c.dynamic ? 'video' : 'scene'})`);
  check('current entries reference real files', () => {
    for (const c of current) assert.ok(fs.existsSync(c.file), c.file);
  });
}

fs.rmSync(tmp, { recursive: true, force: true });

if (failures.length) {
  console.error(`\n${failures.length} 项失败：`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`\n全部通过（${passed} 项断言）`);
