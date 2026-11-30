'use strict';
/**
 * Precompile engine — "预编译" (shader/pipeline warm-up) with an optional cache
 * folder that the launch step then reuses.
 *
 * For the VIctory family this drives:
 *   victory preload <gameDir> --jobs N [--used|--all]
 * and points VICTORY_CACHE_DIR at the chosen cache folder, so every later
 * `victory play` start reads the warmed shaders/pipelines instead of building
 * them at first sight.
 *
 * Ports without a precompile step simply report "该仓库没有预编译步骤".
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ensureDir, slugify } = require('../lib/paths');

/** Where the shared/per-port cache lives for this settings object. */
function resolveCacheDir(settings) {
  const pre = settings.precompile || {};
  const base = pre.cacheDir && pre.cacheDir.trim()
    ? pre.cacheDir.trim()
    : path.join(settings.dataDir || '', 'cache');
  if (pre.cacheMode === 'perPort') return path.join(base, 'per-port');
  return base;
}

/** The cache folder a specific port uses. */
function portCacheDir(settings, repo) {
  const base = resolveCacheDir(settings);
  if ((settings.precompile || {}).cacheMode === 'perPort') {
    return path.join(base, slugify(String(repo).replace(/[\\/]/g, '-')));
  }
  return base;
}

/** Does this adapter expose a precompile step? */
function precompileSupport(adapter) {
  const pre = adapter?.preload;
  if (!pre) return { supported: false, reason: '该仓库没有提供预编译/着色器预热命令' };
  if (!pre.exe) return { supported: false, reason: '该仓库没有预编译程序' };
  return { supported: true, reason: '' };
}

/**
 * Build the precompile argv + env for one port without running it (dry run,
 * used by the UI preview and by the tests).
 */
function buildPrecompileArgs({ adapter, settings, installed, gameExe, cacheDir, repo }) {
  const support = precompileSupport(adapter);
  if (!support.supported) throw new Error(support.reason);
  const pre = adapter.preload;
  const portDir = installed?.portDir || '';
  const preExe = path.isAbsolute(pre.exe) ? pre.exe : path.join(portDir, pre.exe);
  const target = cacheDir || portCacheDir(settings, repo || adapter.repo);

  const jobCount = Number((settings.precompile || {}).jobs || 0);
  const ctx = {
    gameDir: settings.gameDir || '',
    gameExe: gameExe || '',
    portDir,
    cacheDir: target,
    dataDir: settings.dataDir || '',
    // 0 means "let the port decide": every port here defaults to all logical
    // cores, and passing `--jobs 0` is rejected outright (clap: "number would
    // be zero for non-zero type"), so an unset job count must expand to nothing
    // and take the flag with it.
    jobs: jobCount > 0 ? String(jobCount) : '',
    mode: (settings.precompile || {}).mode || 'auto',
  };
  const expand = (value) => String(value).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (ctx[k] === undefined ? '' : String(ctx[k])));

  const args = [];
  for (const item of pre.argsTemplate || []) {
    const filled = expand(item);
    if (filled !== '') {
      args.push(filled);
      continue;
    }
    // A placeholder that resolved to nothing must not leave its flag behind:
    // `--jobs` with no value makes clap exit with code 2.
    if (/^\{[a-zA-Z0-9_]+\}$/.test(String(item)) && args.length && /^--?[a-zA-Z]/.test(args[args.length - 1])) {
      args.pop();
    }
  }
  // The template may already spell out `--jobs {jobs}` (it does for every
  // VIctory-family port); appending a second `--jobs` makes clap reject the
  // whole command line ("cannot be used multiple times"), so only add it when
  // the template does not carry it.
  if (ctx.jobs && Number(ctx.jobs) > 0 && pre.supportsJobs !== false && !args.includes('--jobs')) {
    args.push('--jobs', String(ctx.jobs));
  }
  if (pre.supportsMode !== false) {
    if (ctx.mode === 'used' && !args.includes('--used')) args.push('--used');
    else if (ctx.mode === 'all' && !args.includes('--all')) args.push('--all');
  }
  for (const extra of (settings.precompile || {}).extraArgs || []) {
    const filled = expand(extra);
    if (filled) args.push(filled);
  }
  // The user's own extra arguments are appended blindly, so typing `--jobs 8`
  // into that field would resurrect the very duplicate this function exists to
  // avoid. Drop a second occurrence of any single-valued flag.
  const SINGLE_VALUE = new Set(['--jobs', '--threads', '--console', '--mode']);
  const seen = new Set();
  const deduped = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (SINGLE_VALUE.has(arg)) {
      if (seen.has(arg)) {
        if (i + 1 < args.length && !args[i + 1].startsWith('-')) i += 1;
        continue;
      }
      seen.add(arg);
    }
    deduped.push(arg);
  }

  const env = {};
  for (const [key, value] of Object.entries(pre.env || {})) env[key] = expand(value);
  for (const key of pre.cacheEnvKeys || ['VICTORY_CACHE_DIR']) env[key] = target;
  return { exe: preExe, args: deduped, env, cwd: portDir, cacheDir: target, notes: pre.notes || '' };
}

/**
 * Translate one line of a port's precompile output into a percentage.
 *
 * Each family reports progress differently and only some lines carry a total:
 *   victory      "19000 shaders in the cache, file 36 of 70 (51 %, 83 % of bytes), 45 s"
 *                -> exact, from "file X of Y" (or the bracketed percent)
 *   ScarlettPort "prepare step 1/3 shaders" + "1200 shaders in the cache, 1 s"
 *                -> step index gives a coarse position, the count refines it
 *   leonida      "warm-up 1000 shaders so far, 55 s"
 *                -> no total; ramp asymptotically towards the observed ceiling
 * Returns null when the line says nothing about progress.
 */
function parsePortProgress(text) {
  const line = String(text);
  // victory: "file 36 of 70 (51 %, 83 % of bytes)". The file count and the byte
  // count disagree a lot (shader containers differ wildly in size), and the
  // byte figure is what the run actually has left to chew through, so prefer it
  // and fall back to the file ratio only when it is absent.
  const bytesPct = /\(\s*\d+(?:\.\d+)?\s*%\s*,\s*(\d+(?:\.\d+)?)\s*%\s*of\s+bytes\s*\)/i.exec(line);
  const fileOf = /file\s+(\d+)\s+of\s+(\d+)/i.exec(line);
  if (fileOf && Number(fileOf[2]) > 0) {
    const done = Number(fileOf[1]);
    const total = Number(fileOf[2]);
    if (bytesPct) {
      return { pct: Number(bytesPct[1]), note: `文件 ${done}/${total}（按字节 ${Math.round(Number(bytesPct[1]))}%）` };
    }
    const pct = (done / total) * 100;
    return { pct, note: `文件 ${done}/${total}（${Math.round(pct)}%）` };
  }
  const shadersInCache = /(\d+)\s+shaders in the cache/i.exec(line);
  if (shadersInCache) {
    const n = Number(shadersInCache[1]);
    // 26k shaders is the observed ceiling for the VI titles; the curve never
    // reaches 100% so the bar keeps moving without lying about being done.
    const ratio = 1 - Math.exp(-n / 9000);
    return { pct: ratio * 100, note: `${n} 个着色器已入缓存` };
  }
  const warmUp = /(\d+)\s+shaders so far/i.exec(line);
  if (warmUp) {
    const n = Number(warmUp[1]);
    const ratio = 1 - Math.exp(-n / 18000);
    return { pct: ratio * 100, note: `${n} 个着色器` };
  }
  // ScarlettPort announces its three phases; each is worth a third of the run.
  const step = /prepare step\s+(\d+)\s*\/\s*(\d+)/i.exec(line);
  if (step && Number(step[2]) > 0) {
    const idx = Number(step[1]) - 1;
    const total = Number(step[2]);
    return { pct: (idx / total) * 100, note: `阶段 ${step[1]}/${total}` };
  }
  const exact = /(\d+)\s*\/\s*(\d+)/.exec(line);
  if (exact && Number(exact[2]) > 0) {
    const done = Number(exact[1]);
    const total = Number(exact[2]);
    return { pct: (done / total) * 100, note: `${done}/${total}` };
  }
  return null;
}

/**
 * Run the precompile step for one deployed port.
 * @returns {Promise<{cacheDir, exitCode}>}
 */
function runPrecompile({ job, adapter, settings, installed, gameExe, cacheDir, repo }) {
  const plan = buildPrecompileArgs({ adapter, settings, installed, gameExe, cacheDir, repo });
  const preExe = plan.exe;
  const target = plan.cacheDir;
  if (!fs.existsSync(preExe)) throw new Error(`预编译程序不存在：${preExe}`);
  ensureDir(target);
  const args = plan.args;
  const env = { ...process.env, ...plan.env };
  const portDir = plan.cwd;

  job.log(`预编译：${preExe}`);
  job.log(`参数：${args.join(' ') || '（无）'}`);
  job.log(`缓存目录：${target}`);
  job.setProgress(2, '预编译着色器与管线', path.basename(preExe));

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn(preExe, args, {
      cwd: portDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.attach(child);
    let lines = 0;
    let lastPct = 0;
    // clap writes its complaints to stderr as "error: ..." lines. Surfacing
    // them beats a bare "退出代码 2" — the user can see which flag the port
    // rejected without opening a terminal.
    const errLines = [];
    const collectError = (text) => {
      for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.trim();
        if (/^(error|warning):/i.test(line)) {
          errLines.push(line);
          if (errLines.length > 6) errLines.shift();
        }
      }
    };
    const onData = (buf) => {
      const text = buf.toString();
      job.log(text, 'debug');
      collectError(text);
      lines += 1;
      const parsed = parsePortProgress(text);
      if (parsed) {
        // Ports occasionally reprint an older counter (a new file resets the
        // shader count); the bar must never move backwards.
        lastPct = Math.max(lastPct, parsed.pct);
        job.setProgress(Math.min(92, 4 + (lastPct / 100) * 88), '预编译着色器与管线', parsed.note);
        return;
      }
      // Nothing recognised yet (startup banner, warnings): a slow time ramp
      // keeps the bar alive without ever claiming to be near the end.
      const elapsed = (Date.now() - startedAt) / 1000;
      const ratio = 1 - Math.exp(-elapsed / 180);
      lastPct = Math.max(lastPct, ratio * 100);
      job.setProgress(Math.min(92, Math.max(4 + lines * 0.4, 4 + (lastPct / 100) * 88)), '预编译着色器与管线', text.trim().slice(0, 120));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (job.cancelled) {
        reject(new Error('已取消'));
        return;
      }
      if (code !== 0) {
        const detail = errLines.length ? `：${errLines[errLines.length - 1]}` : '';
        reject(new Error(`预编译进程退出（代码 ${code}）${detail}`));
        return;
      }
      job.setProgress(100, '预编译完成', target);
      job.log('预编译完成，缓存已就绪');
      resolve({ cacheDir: target, exitCode: code });
    });
  });
}

module.exports = { runPrecompile, buildPrecompileArgs, resolveCacheDir, portCacheDir, precompileSupport, parsePortProgress };
