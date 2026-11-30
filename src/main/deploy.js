'use strict';
/**
 * Deploy engine — "一键部署" for one repository.
 *
 *   resolve release  ->  pick asset  ->  download  ->  extract/copy  ->  find exe
 *
 * The engine is deliberately conservative: it never invents an artifact. When a
 * project has no release (or only source code) the job fails with the adapter's
 * skipReason, which the UI shows as "跳过".
 */
const fs = require('fs');
const path = require('path');
const { ensureDir, repoSegment, slugify } = require('./lib/paths');
const { download, extract, dirSize, rmrf } = require('./lib/fsx');

const EXE_SKIP = /^(unins|setup|install|vc_?redist|dxsetup|dotnet|crashpad|elevate|notification|squirrel)/i;
const EXE_BOOST = /(victory|scarlett|gta|leonida|americas|launcher|port|runtime|xenia|emulator|play)/i;
const EXE_DEMOTE = /(crash|report|updater|helper|service|benchmark|test|probe|sample)/i;

function assetKind(name) {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.7z')) return '7z';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tar.gz';
  if (lower.endsWith('.exe') || lower.endsWith('.msi')) return 'exe';
  if (lower.endsWith('.rar')) return 'rar';
  return 'other';
}

/** Score an asset: higher = more likely the Windows build we want. */
function scoreAsset(asset, adapter) {
  const name = String(asset.name || '');
  const lower = name.toLowerCase();
  let score = 0;
  if (/source\s*code|\.tar\.gz$/.test(lower) && !/win/.test(lower)) score -= 50;
  if (/win|windows|x64|x86_64|amd64/.test(lower)) score += 25;
  if (/linux|proton|steamdeck|macos|darwin|android/.test(lower)) score -= 40;
  if (/debug|pdb|symbols|sdk|source/.test(lower)) score -= 30;
  const kind = assetKind(name);
  if (kind === 'zip') score += 12;
  if (kind === '7z') score += 8;
  if (kind === 'exe') score += 4;
  if (kind === 'rar') score -= 5;
  if (kind === 'other') score -= 10;
  const pattern = adapter?.release?.assetPattern;
  if (pattern) {
    try {
      if (new RegExp(pattern, 'i').test(name)) score += 100;
    } catch {
      /* bad pattern from a remote manifest: ignore */
    }
  }
  // prefer the biggest artifact: builds ship more than readme bundles
  if (asset.size) score += Math.min(20, Math.log10(Math.max(1, asset.size)) * 3);
  return score;
}

function pickAsset(assets, adapter) {
  const usable = (assets || []).filter((a) => assetKind(a.name) !== 'other' || /\.(exe|zip|7z|rar|tgz)$/i.test(a.name));
  if (!usable.length) return null;
  return usable
    .map((a) => ({ asset: a, score: scoreAsset(a, adapter) }))
    .sort((a, b) => b.score - a.score)[0].asset;
}

function pickRelease(releases) {
  const list = (releases || []).filter((r) => !r.draft);
  if (!list.length) return null;
  const stable = list.filter((r) => !r.prerelease);
  const pool = stable.length ? stable : list;
  return pool.slice().sort((a, b) => {
    const ta = Date.parse(a.publishedAt || 0) || 0;
    const tb = Date.parse(b.publishedAt || 0) || 0;
    return tb - ta;
  })[0];
}

/** Find the most plausible executable under dir. */
function findExe(dir, adapter) {
  const wanted = adapter?.launch?.exe;
  if (wanted) {
    const direct = path.join(dir, wanted);
    if (fs.existsSync(direct)) return direct;
  }
  const found = [];
  const walk = (p, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) {
        if (/^(node_modules|\.git|docs?|src|target|crates|assets|shaders?|sdk)$/i.test(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && /\.exe$/i.test(e.name)) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          /* ignore */
        }
        let score = Math.log10(Math.max(1, size)) * 4;
        if (EXE_BOOST.test(e.name)) score += 20;
        if (EXE_DEMOTE.test(e.name)) score -= 25;
        if (EXE_SKIP.test(e.name)) score -= 60;
        // shallower is better
        score -= depth * 2;
        found.push({ full, score, size });
      }
    }
  };
  walk(dir, 0);
  if (!found.length) return null;
  found.sort((a, b) => b.score - a.score);
  return found[0].full;
}

function relativeExe(dir, exePath) {
  return path.relative(dir, exePath).split(path.sep).join('/');
}

/**
 * Decide whether an archive's single top-level folder should be lifted away.
 *
 * Zips come in three shapes and the manifest's entry hint is the only thing
 * that can tell them apart:
 *   staging/play.ps1                  -> hint has no folder, lifting would break it
 *   staging/leonida/leonida.exe       -> hint already matches, keep as is
 *   staging/wrap/leonida/leonida.exe  -> lift `wrap` so the hint matches again
 *
 * @returns {{wrapper: string, lift: boolean}}
 */
function planStripRoot(staging, exeHint, adapter) {
  if (adapter?.deploy?.stripRootDir === false) return { wrapper: '', lift: false };
  let entries;
  try {
    entries = fs.readdirSync(staging, { withFileTypes: true });
  } catch {
    return { wrapper: '', lift: false };
  }
  if (entries.length !== 1 || !entries[0].isDirectory()) return { wrapper: '', lift: false };
  const wrapper = entries[0].name;
  const hint = String(exeHint || '').replace(/[\\/]+/g, path.sep);
  // No hint (GUI-only or auto-detected ports): a lone wrapper folder is almost
  // always packaging noise, so flatten it and let the entry search work.
  if (!hint) return { wrapper, lift: true };
  const atRoot = fs.existsSync(path.join(staging, hint));
  const insideWrapper = fs.existsSync(path.join(staging, wrapper, hint));
  if (atRoot) return { wrapper, lift: false };
  if (insideWrapper) return { wrapper, lift: true };
  // Hint points into a folder that the wrapper itself provides (e.g. hint
  // "GTA6-BootTest/go.ps1" with wrapper "GTA6-BootTest-main") — keep it.
  if (hint.split(path.sep)[0] === wrapper) return { wrapper, lift: false };
  return { wrapper, lift: true };
}

/**
 * Deploy one adapter.
 * @returns {Promise<{repo,portDir,exe,version,sizeBytes}>}
 */
async function deployPort({
  job,
  adapter,
  catalog,
  store,
  deployRoot,
  downloadsDir,
  proxy = null,
  preferGithub = false,
}) {
  if (!adapter) throw new Error('没有该仓库的适配配置');
  if (!adapter.deployable) throw new Error(adapter.skipReason || '该仓库没有可部署的构建产物');

  const repo = adapter.repo;
  job.setProgress(2, '解析发布信息', repo);
  job.log(`仓库：${repo}`);
  job.log(`适配：${adapter.familyLabel || adapter.family} · 部署方式 ${adapter.deploy.strategy}`);

  // 1. release --------------------------------------------------------------
  // The built-in manifest pins one known-good release per repo; when the caller
  // is applying an update we must look at GitHub instead of that snapshot.
  let release = !preferGithub && adapter.release && Array.isArray(adapter.release.assets) && adapter.release.assets.length
    ? adapter.release
    : null;
  let releaseSource = 'adapter';
  if (!release) {
    job.log('查询 GitHub Releases…');
    const res = await catalog.release(repo);
    if (!res.ok) throw new Error(`无法获取发布信息：${res.reason}`);
    const picked = pickRelease(res.releases);
    if (!picked) throw new Error(adapter.skipReason || '该仓库没有发布任何 Release，无法一键部署');
    release = picked;
    releaseSource = 'github';
  }
  const asset = pickAsset(release.assets, adapter);
  if (!asset) throw new Error('该 Release 没有可用的构建产物（可能只提供源码）');

  const tag = release.tag || release.name || 'latest';
  job.log(`发布版本：${tag}（${releaseSource === 'adapter' ? '内置清单' : 'GitHub'}）`);
  job.log(`产物：${asset.name}${asset.size ? `（${(asset.size / 1048576).toFixed(1)} MB）` : ''}`);
  job.setProgress(6, '下载构建产物', asset.name);

  // 2. download -------------------------------------------------------------
  const safeTag = slugify(tag);
  const dlDir = ensureDir(path.join(downloadsDir, repoSegment(repo), safeTag));
  const archive = path.join(dlDir, asset.name.replace(/[\\/:*?"<>|]/g, '_'));
  let lastEmit = 0;
  if (fs.existsSync(archive) && (!asset.size || fs.statSync(archive).size === asset.size)) {
    job.log('本地已有完整产物，跳过下载');
  } else {
    await download(asset.url, archive, {
      proxy,
      onProgress: ({ received, total, percent }) => {
        const now = Date.now();
        if (now - lastEmit > 180 || percent >= 100) {
          lastEmit = now;
          job.setProgress(6 + percent * 0.6, '下载构建产物', `${(received / 1048576).toFixed(1)} / ${total ? (total / 1048576).toFixed(1) : '?'} MB`);
        }
      },
    });
  }
  if (job.cancelled) throw new Error('已取消');

  // 3. deploy ---------------------------------------------------------------
  const portDir = path.join(deployRoot, repoSegment(repo));
  const exeHint = String(adapter.launch?.exe || '');
  job.setProgress(70, '部署到本地目录', portDir);
  job.log(`目标目录：${portDir}`);

  if (adapter.deploy.strategy === 'single-exe' || assetKind(asset.name) === 'exe') {
    ensureDir(portDir);
    const target = path.join(portDir, path.basename(archive));
    fs.copyFileSync(archive, target);
    job.log(`已放置可执行文件：${path.basename(target)}`);
  } else {
    const staging = `${portDir}.staging`;
    await rmrf(staging);
    ensureDir(staging);
    job.setProgress(74, '解压构建产物', asset.name);
    const result = await extract(archive, staging, { onData: (t) => job.log(t.trimEnd(), 'debug') });
    if (!result.ok) throw new Error(`解压失败：${result.output.slice(0, 300)}`);
    // Some zips wrap everything in one folder; lift it so the port dir is flat.
    // Whether that is right depends on where the manifest says the entry lives,
    // so ask the extracted tree instead of guessing from the hint's shape.
    const strip = planStripRoot(staging, exeHint, adapter);
    const sourceRoot = strip.lift ? path.join(staging, strip.wrapper) : staging;
    if (strip.wrapper) job.log(strip.lift ? `已跳过压缩包顶层目录：${strip.wrapper}` : `保留压缩包顶层目录：${strip.wrapper}`);

    job.setProgress(84, '写入部署目录', portDir);
    await rmrf(portDir);
    ensureDir(path.dirname(portDir));
    try {
      fs.renameSync(sourceRoot, portDir);
      await rmrf(staging);
    } catch {
      // cross-device or locked: copy instead
      fs.cpSync(sourceRoot, portDir, { recursive: true });
      await rmrf(staging);
    }
  }

  // 4. locate exe -----------------------------------------------------------
  job.setProgress(92, '定位启动程序');
  let exe = null;
  if (adapter.deploy.strategy === 'single-exe') {
    exe = path.join(portDir, path.basename(archive));
  } else if (exeHint) {
    // The adapter knows exactly which binary runs this port; trust it.
    const hinted = path.join(portDir, exeHint.replace(/[\\/]+/g, path.sep));
    if (fs.existsSync(hinted)) exe = hinted;
    else job.log(`清单指定的启动程序不存在：${exeHint}，改为自动搜索`, 'warn');
  }
  if (!exe) exe = findExe(portDir, adapter);
  if (!exe || !fs.existsSync(exe)) {
    throw new Error('部署完成，但目录内没有找到可执行文件；请在设置中手动指定启动程序');
  }
  const rel = relativeExe(portDir, exe);
  job.log(`启动程序：${rel}`);
  job.setProgress(97, '登记安装信息');
  const sizeBytes = dirSize(portDir);
  const entry = {
    repo,
    portDir,
    exe: rel,
    version: tag,
    deployedAt: new Date().toISOString(),
    sizeBytes,
    adapterId: adapter.id,
    source: asset.url,
  };
  store.markInstalled(entry);
  job.setProgress(100, '部署完成', `${(sizeBytes / 1048576).toFixed(0)} MB`);
  job.log(`部署完成：${rel}（${(sizeBytes / 1048576).toFixed(0)} MB）`);
  return entry;
}

module.exports = { deployPort, pickAsset, pickRelease, findExe, assetKind, scoreAsset, planStripRoot };
