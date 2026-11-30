'use strict';
/**
 * Portable packer.
 *
 * Produces `dist/VI All-in-one Launcher/` — an unpacked, no-install app — and
 * `dist/VIAllInOneLauncher-<version>-win-x64.zip`.
 *
 * It reuses the Electron runtime that `npm install` already put in
 * node_modules/electron/dist, so no extra download and no electron-builder
 * dependency is needed.
 *
 *   node tools/pack.js            # build the portable folder + zip
 *   node tools/pack.js --no-zip   # folder only
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_NAME = PKG.productName || 'VI All-in-one Launcher';
const OUT_DIR = path.join(DIST, APP_NAME);
const OUT_APP = path.join(OUT_DIR, 'resources', 'app');

const INCLUDE = [
  'package.json',
  'src',
  'resources',
  'assets',
  'ref.png',
  'README.md',
  'LICENSE',
  'docs',
];
const EXCLUDE_REL = new Set(['node_modules', 'dist', 'shots', 'research', 'tools', 'test-out']);

function log(...args) {
  console.log('[pack]', ...args);
}

function copyTree(from, to, skip = EXCLUDE_REL) {
  const stat = fs.statSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from)) {
      if (skip.has(entry)) continue;
      copyTree(path.join(from, entry), path.join(to, entry), skip);
    }
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function rmrf(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

/**
 * Stamp the app icon and version info into the packaged exe.
 *
 * Electron's exe keeps the icon in its resource section, so renaming the file
 * leaves the generic Electron icon in Explorer. We rewrite resource 1 (icon
 * group, id 1, lang 1033) with our multi-size .ico and fill the version strings
 * so file properties read "VI All-in-one Launcher 1.0.1" instead of "Electron".
 *
 * resedit is a devDependency; if it is missing we keep going with a warning —
 * the app still shows the right icon at runtime via BrowserWindow({icon}).
 */
function brandExe(exePath) {
  let ResEdit;
  try {
    ResEdit = require('resedit');
  } catch {
    log('提示：未安装 resedit，跳过 exe 图标/版本写入（运行时图标仍然正确）');
    return;
  }
  const icoPath = path.join(ROOT, 'assets', 'icon.ico');
  if (!fs.existsSync(icoPath)) {
    log('提示：缺少 assets/icon.ico，跳过 exe 图标写入');
    return;
  }
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    1,
    1033,
    iconFile.icons.map((icon) => icon.data)
  );

  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (!vi) {
    log('提示：exe 里没有版本资源，跳过版本写入');
    return;
  }
  // Electron ships one version block (lang 1033); keep its SquirrelAwareVersion
  // and every other key, only overwrite the ones that name the product.
  const lang = vi.getAllLanguagesForStringValues()[0] || { lang: 1033, codepage: 1200 };
  const current = vi.getStringValues(lang) || {};
  vi.setStringValues(
    lang,
    Object.assign({}, current, {
      ProductName: APP_NAME,
      FileDescription: APP_NAME,
      CompanyName: PKG.author || APP_NAME,
      LegalCopyright: `Copyright © ${new Date().getFullYear()} ${PKG.author || APP_NAME}`,
      OriginalFilename: path.basename(exePath),
      InternalName: APP_NAME,
      FileVersion: PKG.version,
      ProductVersion: PKG.version,
    })
  );
  vi.setFileVersion(...versionQuad(PKG.version));
  vi.setProductVersion(...versionQuad(PKG.version));
  vi.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  log('已写入 exe 图标与版本信息 →', path.basename(exePath));
}

/** "1.0.1" -> [1, 0, 1, 0]; tolerates "1.0.1-alpha.2" and missing parts. */
function versionQuad(version) {
  const parts = String(version || '0.0.0')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10))
    .filter((n) => Number.isFinite(n));
  while (parts.length < 4) parts.push(0);
  return parts.slice(0, 4);
}

function main() {
  const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
    console.error('找不到 node_modules/electron/dist/electron.exe，先运行 npm install');
    process.exit(1);
  }

  log('清理', path.relative(ROOT, DIST));
  rmrf(OUT_DIR);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  log('复制 Electron 运行时');
  copyTree(electronDist, OUT_DIR, new Set());

  // Rename the launcher binary and drop the dev-only pieces Electron ships.
  const exeName = `${APP_NAME}.exe`;
  const srcExe = path.join(OUT_DIR, 'electron.exe');
  const dstExe = path.join(OUT_DIR, exeName);
  fs.renameSync(srcExe, dstExe);
  for (const junk of ['resources/default_app.asar', 'version', 'LICENSES.chromium.html']) {
    rmrf(path.join(OUT_DIR, junk));
  }

  // The window/taskbar icon comes from the runtime at load time, but Explorer,
  // shortcuts and the "Open with" dialog read it straight out of the exe — so
  // stamp our icon and version strings into the PE resources as well.
  brandExe(dstExe);

  log('复制应用代码 →', path.relative(ROOT, OUT_APP));
  fs.mkdirSync(OUT_APP, { recursive: true });
  for (const entry of INCLUDE) {
    const from = path.join(ROOT, entry);
    if (!fs.existsSync(from)) continue;
    copyTree(from, path.join(OUT_APP, entry));
  }

  // Trim dev-only bits that live inside the copied app tree.
  rmrf(path.join(OUT_APP, 'tools'));
  rmrf(path.join(OUT_APP, 'shots'));
  // The 600px master artwork is only an input for tools/make-icon.py.
  rmrf(path.join(OUT_APP, 'assets', 'icon-source.png'));

  const pkg = { ...PKG };
  delete pkg.devDependencies;
  pkg.main = 'src/main/main.js';
  fs.writeFileSync(path.join(OUT_APP, 'package.json'), JSON.stringify(pkg, null, 2));

  fs.writeFileSync(
    path.join(OUT_DIR, 'README-运行说明.txt'),
    [
      `${APP_NAME} ${PKG.version}`,
      '',
      `双击 ${exeName} 启动，无需安装。`,
      '',
      '首次使用：',
      '  1. 在「设置 → 游戏目录」选择你自己的 GTA VI Xbox Series 版本目录',
      '     （需含 game_scarlett_master.exe 与 *.rpf，约 200GB）。',
      '  2. 回到主页，点「选择游戏仓库」挑一个可部署的移植仓库。',
      '  3. 点「一键部署」下载它的 Release 产物；部署完成后点「启动游戏」。',
      '',
      '数据目录：%LOCALAPPDATA%\\LauncherVI',
      '  settings.json  配置   cache/  云档案与着色器缓存   ports/  已部署的仓库',
      '',
      '本启动器不分发、不下载任何游戏本体文件。',
      '',
    ].join('\r\n')
  );

  const bytes = dirSize(OUT_DIR);
  log(`完成：${path.relative(ROOT, OUT_DIR)} (${(bytes / 1024 / 1024).toFixed(1)} MB)`);

  if (!process.argv.includes('--no-zip')) {
    const zipPath = path.join(DIST, `VIAllInOneLauncher-${PKG.version}-win-x64.zip`);
    rmrf(zipPath);
    log('打包 zip…');
    // bsdtar ships with Windows 10+ and writes a normal .zip.
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), [
      '-a',
      '-c',
      '-f',
      zipPath,
      '-C',
      DIST,
      APP_NAME,
    ]);
    log(`完成：${path.relative(ROOT, zipPath)} (${(fs.statSync(zipPath).size / 1024 / 1024).toFixed(1)} MB)`);
  }
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else {
      try {
        total += fs.statSync(full).size;
      } catch {
        /* ignore */
      }
    }
  }
  return total;
}

main();
