'use strict';
/**
 * First-run / distribution test.
 *
 * Verifies the pieces that make a portable copy work on somebody else's machine:
 *   - the bundled seed populates an empty data dir (dashboard + icons)
 *   - a second start does not overwrite a real download
 *   - the app icon ships and is a valid multi-size .ico
 *   - the portable pack contains seed, icon and every engine module
 *
 *   node tools/test-fresh-install.js            # seed + assets
 *   node tools/test-fresh-install.js --pack     # also inspect dist/
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { seedCache } = require(path.join(ROOT, 'src', 'main', 'lib', 'seed'));

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// --- seed ------------------------------------------------------------------
const seedDir = path.join(ROOT, 'resources', 'seed');
check('内置快照目录存在', fs.existsSync(seedDir));

const seedPayload = JSON.parse(fs.readFileSync(path.join(seedDir, 'dashboard.json'), 'utf8'));
check('快照含 projects', (seedPayload.projects || []).length > 0, `${(seedPayload.projects || []).length}`);
check('快照含 timeline', (seedPayload.timeline || []).length > 0, `${(seedPayload.timeline || []).length}`);

const seedIcons = fs.readdirSync(path.join(seedDir, 'icons'));
check('快照含项目图标', seedIcons.length > 50, `${seedIcons.length} 个`);

const freshDir = tmp('lv-fresh-');
const first = seedCache({ seedDir, cacheDir: path.join(freshDir, 'cache') });
check('首次启动写入档案', first.dashboard === true);
check('首次启动写入图标', first.icons > 50, `${first.icons} 个`);

const seededDash = path.join(freshDir, 'cache', 'dashboard.json');
const seededMeta = JSON.parse(fs.readFileSync(path.join(freshDir, 'cache', 'dashboard.meta.json'), 'utf8'));
check('写入的档案与快照一致', fs.statSync(seededDash).size === fs.statSync(path.join(seedDir, 'dashboard.json')).size);
check('快照 meta 标记为过期（联网即刷新）', seededMeta.seed === true && seededMeta.fetchedAt === '2020-01-01T00:00:00.000Z');

// A real download must win over the seed.
fs.writeFileSync(seededDash, JSON.stringify({ projects: [{ repo: 'real/download' }], timeline: [] }));
const second = seedCache({ seedDir, cacheDir: path.join(freshDir, 'cache') });
const afterSecond = JSON.parse(fs.readFileSync(seededDash, 'utf8'));
check('第二次启动不覆盖已下载档案', second.dashboard === false && afterSecond.projects[0].repo === 'real/download');
check('第二次启动不重复复制图标', second.icons === 0, `${second.icons}`);

const missing = seedCache({ seedDir: path.join(freshDir, 'nope'), cacheDir: path.join(freshDir, 'cache2') });
check('没有快照时安静跳过', missing.skipped === true && !fs.existsSync(path.join(freshDir, 'cache2', 'dashboard.json')));

// --- icon ------------------------------------------------------------------
const ico = path.join(ROOT, 'assets', 'icon.ico');
const png = path.join(ROOT, 'assets', 'icon.png');
check('assets/icon.ico 存在', fs.existsSync(ico));
check('assets/icon.png 存在', fs.existsSync(png));
if (fs.existsSync(ico)) {
  const buf = fs.readFileSync(ico);
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  check('ico 头部合法', reserved === 0 && type === 1 && count >= 5, `count=${count}`);
  check('ico 含 256px 帧', count >= 6, `count=${count}`);
}

// --- portable pack ---------------------------------------------------------
if (process.argv.includes('--pack')) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const outDir = path.join(ROOT, 'dist', pkg.productName || 'VI All-in-one Launcher');
  const app = path.join(outDir, 'resources', 'app');
  check('打包目录存在', fs.existsSync(outDir), outDir);
  if (fs.existsSync(outDir)) {
    check('打包内含可执行文件', fs.existsSync(path.join(outDir, `${pkg.productName || 'VI All-in-one Launcher'}.exe`)));
    check('打包内含 seed', fs.existsSync(path.join(app, 'resources', 'seed', 'dashboard.json')));
    check('打包内含图标', fs.existsSync(path.join(app, 'assets', 'icon.ico')));
    for (const mod of ['seed.js', 'paths.js', 'net.js']) {
      check(`打包内含 lib/${mod}`, fs.existsSync(path.join(app, 'src', 'main', 'lib', mod)));
    }
    for (const mod of ['profile.js', 'pe.js', 'clones.js', 'launch.js']) {
      check(`打包内含 engine/${mod}`, fs.existsSync(path.join(app, 'src', 'main', 'engine', mod)));
    }
    const outPkg = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
    check('打包版本号与源码一致', outPkg.version === pkg.version, `${outPkg.version} vs ${pkg.version}`);
    check('打包不带 devDependencies', !outPkg.devDependencies);
    check('打包不带 tools/research', !fs.existsSync(path.join(app, 'tools')) && !fs.existsSync(path.join(app, 'research')));
    check('打包内含运行说明', fs.existsSync(path.join(outDir, 'README-运行说明.txt')));
  }
}

fs.rmSync(freshDir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '全部通过' : '存在失败'}（${pass} 通过，${fail} 失败）`);
process.exit(fail === 0 ? 0 : 1);
