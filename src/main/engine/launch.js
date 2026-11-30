'use strict';
/**
 * Launch engine.
 *
 * Builds the argv + environment for one deployed port from the launcher settings
 * and the adapter's launch template, then starts it and mirrors its console.
 *
 * The VIctory family is the reference implementation; any adapter can describe
 * its own flags through `launch.argsTemplate` with {placeholders}.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g;

/** Fill {name} in a string from the context map; unknown keys become ''. */
function fill(template, context) {
  return String(template).replace(PLACEHOLDER, (_, key) => {
    const value = context[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

function enabledSets(extraSets) {
  return (extraSets || [])
    .filter((s) => s && s.enabled !== false && s.name)
    .map((s) => ({ name: String(s.name).trim(), value: s.value === undefined ? '1' : String(s.value) }));
}

/**
 * Evaluate a conditional arg guard, e.g. "framegen>0", "res!=off", "seriesS".
 * Unknown/missing context values are falsy, so a guard never throws.
 */
function guardHolds(expr, context) {
  const text = String(expr || '').trim();
  if (!text) return true;
  const m = /^([a-zA-Z0-9_]+)\s*(>=|<=|!=|==|>|<)?\s*(.*)$/.exec(text);
  if (!m) return false;
  const [, key, op, rawRight] = m;
  const left = context[key];
  if (!op) return Boolean(left) && left !== '0' && left !== 'false';
  const right = rawRight.trim();
  const asNumber = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
  const ln = asNumber(left);
  const rn = asNumber(right);
  switch (op) {
    case '>':
      return ln !== null && rn !== null && ln > rn;
    case '<':
      return ln !== null && rn !== null && ln < rn;
    case '>=':
      return ln !== null && rn !== null && ln >= rn;
    case '<=':
      return ln !== null && rn !== null && ln <= rn;
    case '==':
      return String(left) === right;
    case '!=':
      return String(left) !== right;
    default:
      return false;
  }
}

/**
 * Flatten a template into argv strings.
 * Items may be:
 *   "play"                              a plain string (placeholders filled)
 *   { when: "framegen>0", args: [...] }  only when the guard holds
 *   { arg: "--set", value: "..." }       two-token pair
 */
function expandTemplate(template, context) {
  const out = [];
  const push = (item) => {
    if (item === null || item === undefined) return;
    if (typeof item === 'string') {
      const filled = fill(item, context);
      if (filled !== '') out.push(filled);
      return;
    }
    if (typeof item === 'object') {
      if (item.when && !guardHolds(item.when, context)) return;
      if (Array.isArray(item.args)) {
        for (const nested of item.args) push(nested);
        return;
      }
      if (item.arg !== undefined) {
        const flag = fill(item.arg, context);
        if (!flag) return;
        out.push(flag);
        if (item.value !== undefined) {
          const value = fill(item.value, context);
          if (value !== '') out.push(value);
        }
      }
    }
  };
  for (const item of template || []) push(item);
  return out;
}

/**
 * Build the parameter map for a port.
 * Adapter params (from the cloud manifest) are laid over the global settings,
 * so a port can rename or drop a switch without touching the launcher.
 */
function buildContext({ adapter, settings, installed, gameExe, cacheDir }) {
  const p = settings.params || {};
  const pre = settings.precompile || {};
  const dlss = p.dlss || 'quality';
  const framegen = Number(p.framegen) || 0;
  const fgType = p.fgType || 'auto';
  const fps = Number(p.fps) || 1000;
  // leonida takes the upscaler as off|dlaa|quality|balanced|performance and has
  // no ultra-performance tier, so the shared panel value is folded onto its set.
  const dlssLeonida = dlss === 'ultraperformance' ? 'performance' : dlss;
  // Frame generation is two independent switches there: one for DLSS FG, one
  // for FSR FG, plus a multiplier that applies to whichever is on.
  const wantsFsr = fgType === 'fsr' || fgType === 'fsr4';
  // leonida reports one output size to the title, so both the native and the
  // upscaled presets land on the same swap-chain size.
  const resLeonida = p.res === '4k' ? '3840x2160' : '2560x1440';
  return {
    gameExe: gameExe || '',
    // Ports that take the folder (anyxboxseries, klbf-lab, leonida) still work
    // when only the exe is known: the folder is its parent.
    gameDir: settings.gameDir || (gameExe ? path.dirname(gameExe) : ''),
    portDir: installed?.portDir || '',
    portExe: installed ? path.join(installed.portDir, installed.exe) : '',
    cacheDir: cacheDir || '',
    dataDir: settings.dataDir || '',
    res: p.res || '1440',
    resLeonida,
    dlss,
    dlssLeonida,
    framegen,
    framegenOn: framegen > 0 && !wantsFsr ? '1' : '0',
    fsrFramegenOn: framegen > 0 && wantsFsr ? '1' : '0',
    fgType,
    fps,
    // Frame interval in microseconds, the unit leonida and the VIctory family
    // both use for their frame-rate cap.
    fpsIntervalUs: fps > 0 ? Math.round(1000000 / fps) : 0,
    seriesS: p.seriesS ? '1' : '0',
    jobs: pre.jobs || 0,
    mode: pre.mode || 'auto',
  };
}

/**
 * Build the final argv array (without the program itself).
 * Returns { args, env, notes }.
 */
function buildLaunch({ adapter, settings, installed, gameExe, cacheDir }) {
  const ctx = buildContext({ adapter, settings, installed, gameExe, cacheDir });
  const launch = adapter?.launch;
  if (!launch) throw new Error('该仓库没有启动配置');
  const args = [];
  args.push(...expandTemplate(launch.argsTemplate, ctx));
  // Adapter-level always-on flags.
  args.push(...expandTemplate(launch.alwaysArgs, ctx));
  // Global --set switches (VIctory family) and free-form extra args.
  // A GUI-only port has no command line at all: everything it needs arrives
  // through the environment, so both of these are skipped.
  const sets = enabledSets(settings.params?.extraSets);
  if (!launch.guiOnly) {
    if (launch.supportsSet !== false && sets.length) {
      for (const s of sets) args.push('--set', `${s.name}=${s.value}`);
    }
    for (const extra of settings.params?.extraArgs || []) {
      const filled = fill(extra, ctx);
      if (filled) args.push(filled);
    }
  }
  const env = {};
  for (const [key, value] of Object.entries(adapter?.env || {})) {
    env[key] = fill(value, ctx);
  }
  // Declarative picture settings: a port that reads its knobs from the
  // environment (leonida: LEONIDA_DLSS, LEONIDA_FRAMEGEN_X, ...) declares
  // `launch.envParams` instead of argv flags, and the same panel controls then
  // still drive it. Values are ordinary templates, so {dlssLeonida} and
  // friends are computed once in buildContext.
  for (const [key, template] of Object.entries(launch.envParams || {})) {
    const value = fill(template, ctx);
    if (value === '') continue;
    env[key] = value;
  }
  if (cacheDir) {
    for (const key of launch.cacheEnvKeys || []) env[key] = cacheDir;
  }
  const notes = [];
  if (launch.supportsSet === false && sets.length) {
    // A port without --set still reads plain environment variables: leonida
    // takes every LEONIDA_* knob that way, and a GUI-only port has no command
    // line at all. Hand the switches over in the environment instead of
    // dropping them, and say so in the log.
    const applied = [];
    for (const s of sets) {
      const name = String(s.name || '').trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      env[name] = String(s.value ?? '');
      applied.push(name);
    }
    if (applied.length) {
      notes.push(`该仓库不支持 --set 开关，已改为环境变量传入：${applied.join('、')}`);
    } else {
      notes.push('该仓库不支持 --set 开关，额外的参数已忽略');
    }
  }
  return { args, env, ctx, notes };
}

/** Locate the game's main executable under gameDir. */
function findGameExe(gameDir, explicit) {
  if (explicit && fs.existsSync(explicit)) return explicit;
  if (!gameDir || !fs.existsSync(gameDir)) return '';
  const preferred = [
    'game_scarlett_master.exe',
    'GTA6.exe',
    'gtavi.exe',
    'Game.exe',
    'gta6.exe',
  ];
  for (const name of preferred) {
    const full = path.join(gameDir, name);
    if (fs.existsSync(full)) return full;
  }
  const score = (name) => {
    let s = 0;
    if (/scarlett|gta|americas|leonida/i.test(name)) s += 30;
    if (/launcher|setup|crash|unins|vc_?redist|dxsetup|helper|service|test|bench/i.test(name)) s -= 40;
    return s;
  };
  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(gameDir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const e of entries) {
    if (!e.isFile() || !/\.exe$/i.test(e.name)) continue;
    let size = 0;
    try {
      size = fs.statSync(path.join(gameDir, e.name)).size;
    } catch {
      /* ignore */
    }
    found.push({ name: e.name, score: score(e.name) + Math.log10(Math.max(1, size)) * 2 });
  }
  found.sort((a, b) => b.score - a.score);
  return found.length ? path.join(gameDir, found[0].name) : '';
}

// ─────────────────────────────────────────────────── exit diagnosis ──
// Windows hands back the raw NTSTATUS / exception code as the process exit
// code. Node reports it as an unsigned 32-bit number, so 0x80000003 arrives as
// 2147483651 and 0xC0000005 as 3221225477.
const CRASH_BREAKPOINT = 2147483651; // 0x80000003
const EXIT_TEXT = {
  2147483651: ['EXCEPTION_BREAKPOINT（0x80000003）', '运行时或游戏主动触发断点，常见于内存申请失败后自行中断'],
  3221225477: ['EXCEPTION_ACCESS_VIOLATION（0xC0000005）', '访问冲突，多为驱动或运行时读写非法地址'],
  3221225725: ['STACK_OVERFLOW（0xC00000FD）', '栈溢出'],
  3221226505: ['FAST_FAIL（0xC0000409）', '安全 Cookie 被改写或快速失败'],
  3221225620: ['EXCEPTION_INT_DIVIDE_BY_ZERO（0xC0000094）', '整数除零'],
  3221225781: ['STATUS_DLL_NOT_FOUND（0xC0000135）', '缺少依赖 DLL：游戏镜像引用的某个 DLL 端口没有提供 shim（常见于尚不支持的商业游戏）'],
  3221225785: ['STATUS_ENTRYPOINT_NOT_FOUND（0xC0000139）', 'DLL 入口点不匹配'],
  3221225794: ['STATUS_DLL_INIT_FAILED（0xC0000142）', 'DLL 初始化失败'],
};

/** Turn a Windows exit code into a short title + hint. */
function describeExitCode(code) {
  const raw = Number(code);
  const unsigned = raw < 0 ? raw >>> 0 : raw;
  const known = EXIT_TEXT[unsigned];
  if (known) return { code: unsigned, title: known[0], hint: known[1] };
  if (unsigned >= 0xc0000000) {
    return { code: unsigned, title: `0x${unsigned.toString(16).toUpperCase()}`, hint: '系统异常退出码' };
  }
  return { code: unsigned, title: `代码 ${unsigned}`, hint: '' };
}

/**
 * Look for the newest victory-family log and pull the failed allocation out of
 * it. The log names the exact size the title asked for and how much emulated
 * memory was left, which is what turns "代码 2147483651" into an explanation.
 */
function scanVictoryLog(sinceMs, baseDir) {
  const base = baseDir || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'victory', 'logs') : '');
  if (!base) return null;
  let names = [];
  try {
    names = fs.readdirSync(base).filter((n) => n.endsWith('.log'));
  } catch {
    return null;
  }
  const files = names
    .map((name) => {
      const full = path.join(base, name);
      try {
        return { full, name, mtime: fs.statSync(full).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((f) => f && f.mtime >= (sinceMs || 0) - 5000)
    .sort((a, b) => b.mtime - a.mtime);
  if (!files.length) return null;
  for (const file of files.slice(0, 3)) {
    let text = '';
    try {
      const size = fs.statSync(file.full).size;
      const fd = fs.openSync(file.full, 'r');
      const start = Math.max(0, size - 512 * 1024);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);
      text = buf.toString('utf8');
    } catch {
      continue;
    }
    const refused = /XMemVirtualAlloc refused size=(\d+)[^\n]*?error=([^\n(]+)/.exec(text);
    const avail = /total_mb=(\d+) available_mb=(\d+)/.exec(text);
    if (!refused && !avail) continue;
    return {
      file: file.full,
      name: file.name,
      refusedMb: refused ? Math.round(Number(refused[1]) / (1024 * 1024)) : 0,
      error: refused ? refused[2].trim() : '',
      totalMb: avail ? Number(avail[1]) : 0,
      availableMb: avail ? Number(avail[2]) : 0,
    };
  }
  return null;
}

/** Does this adapter understand the Series S switch? */
function supportsSeriesS(adapter) {
  const launch = adapter?.launch;
  if (!launch) return false;
  if (launch.seriesSwitch) return true;
  if (Array.isArray(launch.seriesArgs) && launch.seriesArgs.length) return true;
  try {
    return JSON.stringify(launch.argsTemplate || []).includes('seriesS');
  } catch {
    return false;
  }
}

/** The argv slice that selects the Series S profile for this adapter. */
function seriesArgs(adapter) {
  const explicit = adapter?.launch?.seriesArgs;
  if (Array.isArray(explicit) && explicit.length) return explicit.map((a) => String(a));
  return ['--series-s'];
}

/** Already on the Series S profile? Handles both --series-s and --console series-s. */
function hasSeriesS(args, adapter) {
  const list = args || [];
  if (list.some((a) => a === '--series-s' || a === '-s')) return true;
  for (let i = 0; i < list.length - 1; i += 1) {
    if (list[i] === '--console' && /^series-?s$/i.test(list[i + 1])) return true;
  }
  return Boolean(adapter?.launch?.seriesArgs && list.length && seriesArgs(adapter).every((a) => list.includes(a)));
}

/**
 * Add the Series S profile flags. Appended at the end, which every port accepts:
 * the victory forks read --series-s after --fps, and leonida reads
 * --console series-s after its positional title path.
 */
function withSeriesS(args, adapter) {
  const out = [...(args || [])];
  if (hasSeriesS(out, adapter)) return out;
  const extra = seriesArgs(adapter);
  const dashDash = out.indexOf('--');
  if (dashDash >= 0) out.splice(dashDash, 0, ...extra);
  else out.push(...extra);
  return out;
}

/**
 * Start a port.
 * @returns {Promise<{child, args, env}>}
 */
/**
 * Which program to run for an installed port.
 *
 * The adapter is the authority: detection may have moved off the shell a port
 * ships (Kelvaroq.exe is the desktop workspace, kelvaroq-cli.exe is the one
 * that takes `play <exe>`) while the install record still names the file the
 * archive happened to contain. Running the installed exe with the detected
 * argv is how Kelvaroq ended up reading "play" as a path and answering
 * "Choose an existing .exe file."
 *
 * Falls back to the install record when the declared program is missing, so a
 * manifest that points at a file this release no longer ships still starts.
 */
function resolvePortExe(adapter, installed) {
  const declaredRel = adapter?.launch?.exe || '';
  if (!installed?.portDir) return declaredRel;
  const portDir = installed.portDir;
  const declared = declaredRel ? path.resolve(portDir, declaredRel) : '';
  if (declared && fs.existsSync(declared)) return declared;
  return path.resolve(portDir, installed.exe);
}

function startPort({ job, adapter, settings, installed, gameExe, cacheDir, cwd, silentPlan, extraEnv }) {
  // The silent plan below can swap this for a different entry in the port.
  let portExe = resolvePortExe(adapter, installed);
  if (!portExe || !fs.existsSync(portExe)) throw new Error('启动程序不存在，请先部署该仓库');
  const built = buildLaunch({ adapter, settings, installed, gameExe, cacheDir });
  // A port that ships a GUI shell usually also ships the real engine next to it.
  // When the caller found such an entry, run that instead so no window appears.
  //
  // A verified contract already names the program and the exact argv that ran
  // on a real machine, so a fresh probe must not be allowed to talk over it.
  // That is how anyxboxseries regressed: its contract says
  // `bin/wsx_bootstrap.exe --build <game dir>`, but the probe saw the shipped
  // Start-SignalRun.cmd (a wrapper that hard-codes `--sample`, i.e. the Signal
  // Run self-test) and replaced the whole command line with it.
  let args = built.args;
  // A checkout engine outranks the shipped contract: ports like AnyXboxX ship a
  // shell whose contract is "run the shell", but the shell then insists on
  // rebuilding its engine with cargo and dies when no MSVC linker is installed.
  // Starting the already-built engine is the only path that works.
  const cloneEnginePlan = silentPlan?.ok && silentPlan.strategy === 'clone-engine';
  const contractIsAuthoritative = adapter?.launch?.verified === true && !cloneEnginePlan;
  if (contractIsAuthoritative && silentPlan?.ok && silentPlan.exe) {
    job.log(`该端口使用随包附带的启动契约，忽略探测到的入口：${silentPlan.exe}`, 'info');
    silentPlan = null;
  }
  if (silentPlan && silentPlan.ok && silentPlan.exe) {
    const silentExe = path.resolve(installed.portDir, silentPlan.exe);
    if (fs.existsSync(silentExe)) {
      // When the silent entry IS the program the adapter already targets
      // (victory.exe is both the GUI and the CLI), the adapter template is the
      // complete command line. Replacing it with the bare "play <exe>" plan
      // would silently drop --res / --dlss / --framegen / --series-s.
      const sameTarget = path.resolve(portExe).toLowerCase() === silentExe.toLowerCase();
      portExe = silentExe;
      if (sameTarget && built.args.length) {
        job.log(`静默启动：${silentPlan.note || silentPlan.strategy}（沿用完整参数）`, 'info');
      } else {
        args = expandTemplate(silentPlan.args && silentPlan.args.length ? silentPlan.args : ['{gameExe}'], built.ctx);
        job.log(`静默启动：${silentPlan.note || silentPlan.strategy}`, 'info');
      }
    } else {
      job.log(`静默入口不存在，回退到图形界面：${silentPlan.exe}`, 'warn');
    }
  }
  const workdir = cwd || path.dirname(portExe);
  // buildLaunch already injected the adapter's cache/game variables; the process
  // environment is only the base so the port still sees PATH, TEMP, ...
  const env = { ...process.env, ...built.env, ...(extraEnv || {}) };

  // Rust ports log through stderr even for INFO lines, so the level comes from
  // the line itself rather than from the stream it arrived on.
  const streamLevel = (text, fallback) => {
    if (/\bERROR\b|\bpanicked\b/i.test(text)) return 'err';
    if (/\bWARN\b/i.test(text)) return 'warn';
    if (/\bINFO\b|\bDEBUG\b|\bTRACE\b/i.test(text)) return 'info';
    return fallback;
  };
  const canFallBackToSeriesS = supportsSeriesS(adapter) && !hasSeriesS(args, adapter) && !built.ctx.seriesS.startsWith('1');
  let retried = false;
  let firstChild = null;

  const run = (runArgs, attempt) => {
    job.log(`启动：${portExe}`);
    job.log(`参数：${runArgs.join(' ') || '（无）'}`);
    if (cacheDir) job.log(`着色器缓存：${cacheDir}`);
    for (const note of built.notes) job.log(note, 'warn');
    const startedAt = Date.now();
    // Node cannot spawn a .cmd/.bat directly on Windows: it answers EINVAL
    // ("spawn EINVAL"), which is what edupode/anyxboxseries and
    // OnlyMoisties/GTA6-BootTest hit. They have to go through cmd.exe /c.
    // Node cannot spawn a .cmd/.bat directly on Windows: it answers EINVAL.
    // PowerShell scripts have the same problem. Both go through an interpreter.
    const isBatch = /\.(cmd|bat)$/i.test(portExe);
    const isPs1 = /\.ps1$/i.test(portExe);
    const isScript = isBatch || isPs1;
    const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a);
    let spawnExe = portExe;
    let spawnArgs = runArgs;
    if (isBatch) {
      spawnExe = process.env.ComSpec || 'cmd.exe';
      // cmd /s /c strips exactly one pair of outer quotes, so the command line
      // keeps one extra pair around the script path: ""C:\dir\x.cmd" "arg"".
      const cmdLine = [`"${portExe}"`, ...runArgs.map(quote)].join(' ');
      spawnArgs = ['/d', '/s', '/c', `"${cmdLine}"`];
    } else if (isPs1) {
      spawnExe = 'powershell.exe';
      spawnArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', portExe, ...runArgs];
    }
    if (isBatch) job.log('入口是批处理脚本，通过 cmd.exe /c 启动', 'info');
    if (isPs1) job.log('入口是 PowerShell 脚本，通过 powershell.exe -File 启动', 'info');
    const child = spawn(spawnExe, spawnArgs, {
      cwd: workdir,
      env,
      windowsHide: false,
      // Only cmd.exe needs a hand-written command line; powershell takes an
      // argument array and Node quotes each entry itself.
      windowsVerbatimArguments: isBatch,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.attach(child);
    child.stdout.on('data', (d) => job.log(d.toString(), streamLevel(d.toString(), 'info')));
    child.stderr.on('data', (d) => job.log(d.toString(), streamLevel(d.toString(), 'err')));
    child.on('error', (err) => job.log(`启动失败：${err.message}`, 'err'));
    child.on('close', (code) => {
      const info = describeExitCode(code);
      job.log(`进程退出（代码 ${code}）${info.hint ? `：${info.title}` : ''}`, code === 0 ? 'info' : 'err');
      if (code === 0) {
        // A self-test port renders its probe frame and exits on purpose. Saying
        // "done" alone makes the user think the game just closed on them.
        if (adapter?.launch?.selfTest) {
          job.log('该端口是工具链自检：它验证完 Xbox 桥接就正常退出，不会进入游戏。', 'warn');
          job.finish('done', { exitCode: 0, selfTest: true });
          return;
        }
        job.finish('done', { exitCode: 0 });
        return;
      }
      // A breakpoint right after start-up on a Series X profile is the title
      // running out of emulated memory. Explain it, then retry once on the
      // Series S profile (1280x720 pool) before giving up.
      const crashed = info.code === CRASH_BREAKPOINT || (info.code >= 0xc0000000 && info.code < 0xc1000000);
      const quickDeath = Date.now() - startedAt < 10 * 60 * 1000;
      if (crashed && quickDeath) {
        const evidence = scanVictoryLog(startedAt);
        if (evidence?.refusedMb) {
          job.log(
            `诊断：游戏申请 ${evidence.refusedMb} MB 模拟内存失败（${evidence.error || '内存不足'}），` +
              `运行时池 total=${evidence.totalMb} MB / available=${evidence.availableMb} MB。`,
            'err'
          );
          if (evidence.name) job.log(`运行日志：${evidence.file}`, 'info');
        }
        if (canFallBackToSeriesS && !retried) {
          retried = true;
          job.log('自动降级：改用 Series S 档（1280×720 内部渲染、更小的模拟内存池）重新启动一次…', 'warn');
          const retryArgs = withSeriesS(runArgs, adapter);
          run(retryArgs, attempt + 1);
          return;
        }
        if (!canFallBackToSeriesS && !hasSeriesS(runArgs, adapter)) {
          job.log('提示：该仓库不支持 Series S 开关，无法自动降级；可尝试关闭帧生成、降低分辨率档，或改用 --set VICTORY_MEMORY_FLOOR_MB 限流。', 'warn');
        } else if (hasSeriesS(runArgs, adapter)) {
          job.log('Series S 档仍然崩溃：模拟内存池已是最小档，请检查页面文件是否足够（建议系统托管 ≥ 32 GB），或减少同时运行的程序。', 'warn');
        }
      }
      job.finish('failed', { exitCode: code, title: info.title, hint: info.hint, seriesSRetry: retried });
    });
    return child;
  };

  firstChild = run(args, 1);
  return {
    get child() {
      return firstChild;
    },
    args,
    env: built.env,
    workdir,
    silent: Boolean(silentPlan && silentPlan.ok),
  };
}

module.exports = {
  buildLaunch,
  buildContext,
  startPort,
  resolvePortExe,
  findGameExe,
  fill,
  enabledSets,
  expandTemplate,
  guardHolds,
  // exported for the crash-fallback tests
  describeExitCode,
  scanVictoryLog,
  supportsSeriesS,
  hasSeriesS,
  withSeriesS,
};
