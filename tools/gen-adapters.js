'use strict';
/**
 * Build resources/adapters.json — the built-in, offline adapter catalogue.
 *
 * Sources (all in research/):
 *   verified-launch.json  launch contracts actually watched running on a real
 *                    machine. Highest priority: this is what makes a copy of the
 *                    launcher work on someone else's PC without having to detect
 *                    anything first.
 *   adapters.json    hand-verified per-repo knowledge: which artifact runs, how it
 *                    is launched, how it is warmed, which zip layout it has.
 *   catalog.json     the vi.ramirinko.top project archive (65 runners) — supplies
 *                    titles, tags, stars, logos, status text.
 *   gh-cache/*.json  GitHub release probes, used to fill in any release the
 *                    hand-verified file does not carry.
 *
 * A project with no runnable artifact is kept with deployable:false and a
 * skipReason, so the UI can list it and grey it out ("没有仓库的跳过").
 *
 *   node tools/gen-adapters.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RESEARCH = path.join(ROOT, 'research');
const OUT = path.join(ROOT, 'resources', 'adapters.json');

const FAMILY_LABEL = {
  victory: 'VIctory 系运行时',
  recomp: '静态重编译',
  'compat-layer': 'Xbox 兼容层',
  emulator: '模拟器',
  research: '研究 / 调试工具',
  tool: '启动器工具',
  other: '未分类',
};

const CACHE_ENV = {
  victory: 'VICTORY_CACHE_DIR',
  'compat-layer': 'SCARLETT_CACHE_DIR',
  recomp: '',
  emulator: '',
  research: '',
};

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function slug(repo) {
  return String(repo).replace(/[\\/:*?"<>|]+/g, '_');
}

/** Normalise a scout `params` array onto the launcher's key-based schema. */
function normaliseParams(params) {
  return (params || []).map((p) => ({
    key: p.key || p.id || '',
    label: p.label || p.key || p.id || '',
    type: p.type === 'number' ? 'number' : p.type === 'bool' ? 'bool' : p.type === 'text' ? 'text' : 'select',
    options: p.options || [],
    min: p.min,
    max: p.max,
    step: p.step,
    default: p.default,
    env: p.env || '',
    note: p.note || '',
  })).filter((p) => p.key);
}

/**
 * Precompile steps, only where the port really ships a headless CLI for it.
 * A GUI-only port warms its own shaders from its own window, so preload stays
 * null and the UI says so instead of inventing a command.
 */
const PRELOAD_OVERRIDE = {
  'trustno1-coder/victory-nvidia': {
    exe: 'victory.exe',
    argsTemplate: ['preload', '{gameDir}'],
    cacheEnvKeys: ['VICTORY_CACHE_DIR'],
    notes: 'victory preload <游戏目录> --jobs N [--used|--all]：预翻译全部着色器（约 1.3 GB）并预建管线（约 27k 条）。首次十几分钟起，之后按「仅补齐」秒级跳过已有项。',
  },
  'doubleghosty/cool_fox': {
    exe: 'target/release/victory.exe',
    argsTemplate: ['preload', '{gameDir}'],
    cacheEnvKeys: ['VICTORY_CACHE_DIR'],
    notes: '与 VIctory 同一 CLI：victory preload <游戏目录>。zip 内的 scripts\\play.ps1 -Warm 做的是同一件事。',
  },
  'rpatty-dev/percyscarlett': {
    exe: 'PercyScarlett-runtime/victory.exe',
    argsTemplate: ['preload', '{gameDir}'],
    cacheEnvKeys: ['VICTORY_CACHE_DIR'],
    notes: '内置的 victory.exe 提供 preload；首次启动也会自行准备一次。',
  },
  'pastiijay/klbf-lab': {
    exe: 'victory.exe',
    argsTemplate: ['preload', '{gameDir}'],
    cacheEnvKeys: ['VICTORY_CACHE_DIR'],
    notes: '包内 victory.exe 可直接 preload；KLBF Lab 界面里的「重新准备着色器」等价。',
  },
  'zigzagboi1/scarlettport': {
    exe: 'runtime/ScarlettPort-Runtime.exe',
    argsTemplate: ['pipeline-cache', '--seed', '--fill'],
    cacheEnvKeys: ['SCARLETT_CACHE_DIR'],
    supportsJobs: false,
    supportsMode: false,
    notes: 'scarlett pipeline-cache --seed --fill：读取游戏自带管线缓存并预填管线库；启动器里的 Prepare 约 20 分钟。若该构建不认此子命令，请改用启动器内的 Prepare。',
  },
  'projectleonidal/leonida': {
    exe: 'leonida/leonida.exe',
    // `--warm all` translates every shader container found under the paths into
    // the cache folder; it is the only translate mode that persists anything.
    // A bare `translate` writes no cache at all, and `--pipelines` only builds
    // host pipelines for the current run.
    argsTemplate: ['translate', '--warm', 'all', '{gameDir}'],
    cacheEnvKeys: ['LEONIDA_CACHE_DIR'],
    // leonida has no --used/--all pair: --warm all is already everything.
    supportsMode: false,
    notes: 'leonida.exe translate --warm all <游戏目录>：把全部着色器预翻译进缓存（约 900 MB / 3 分钟）。之后 run 直接复用，首次进游戏的编译卡顿基本消失。',
  },
};

/**
 * Launch overrides for ports whose shipped CLI differs from the scout's generic
 * entry, or that are GUI-only (nothing to pass on the command line).
 */
const LAUNCH_OVERRIDE = {
  // The VIctory forks that ship the full CLI accept the whole switch family, so
  // every quick-panel control maps to a real flag instead of being dropped.
  'trustno1-coder/victory-nvidia': {
    argsTemplate: [
      'play',
      '{gameExe}',
      '--res',
      '{res}',
      '--dlss',
      '{dlss}',
      { when: 'framegen>0', args: ['--framegen', '{framegen}'] },
      { when: 'fgType!=auto', args: ['--fg-type', '{fgType}'] },
      '--fps',
      '{fps}',
      { when: 'seriesS', args: ['--series-s'] },
    ],
    supportsSet: true,
    notes: '无参数双击 = 直接玩同目录的 title；显式启动用 `victory.exe play <game exe>`。',
  },
  'doubleghosty/cool_fox': {
    argsTemplate: [
      'play',
      '{gameExe}',
      '--res',
      '{res}',
      '--dlss',
      '{dlss}',
      { when: 'framegen>0', args: ['--framegen', '{framegen}'] },
      { when: 'fgType!=auto', args: ['--fg-type', '{fgType}'] },
      '--fps',
      '{fps}',
      { when: 'seriesS', args: ['--series-s'] },
    ],
    supportsSet: true,
    notes: 'cool_fox 与 VIctory 同源，开关一致；Play-VIctory*.cmd 是它的预设入口。',
  },
  'rpatty-dev/percyscarlett': {
    argsTemplate: [
      'play',
      '{gameExe}',
      '--res',
      '{res}',
      '--dlss',
      '{dlss}',
      { when: 'framegen>0', args: ['--framegen', '{framegen}'] },
      { when: 'fgType!=auto', args: ['--fg-type', '{fgType}'] },
      '--fps',
      '{fps}',
      { when: 'seriesS', args: ['--series-s'] },
    ],
    supportsSet: true,
    notes: 'PercyScarlett-runtime/victory.exe 与 VIctory 同源；官方 play.bat 传的是游戏目录，这里显式传 exe。约一半启动会在资源加载时堆损坏，属上游问题。',
  },
  'projectleonidal/leonida': {
    // `run` takes the title exe as a positional argument. Passing it explicitly
    // is what keeps the port from stopping to ask for the game folder (which it
    // otherwise saves to leonida.toml) — the launcher already knows it.
    argsTemplate: ['run', '{gameExe}', '--execute', { when: 'seriesS', args: ['--console', 'series-s'] }],
    // leonida spells the console profile as a two-token flag, not --series-s.
    seriesArgs: ['--console', 'series-s'],
    // leonida has no --set switch: its own toml holds the tunables.
    supportsSet: false,
    // …but every picture knob is a LEONIDA_* variable, so the shared panel
    // (resolution / DLSS / frame generation / frame-rate cap) still drives it.
    envParams: {
      LEONIDA_FULLSCREEN_RES: '{resLeonida}',
      LEONIDA_DLSS: '{dlssLeonida}',
      LEONIDA_FRAMEGEN: '{framegenOn}',
      LEONIDA_FSR_FRAMEGEN: '{fsrFramegenOn}',
      LEONIDA_FRAMEGEN_X: '{framegen}',
      LEONIDA_FRAME_INTERVAL_US: '{fpsIntervalUs}',
    },
    // Belt and braces: even a port that reads the folder from the environment
    // starts correctly, and LAUNCHER_GAME_DIR shows up in the log.
    env: {
      LEONIDA_GAME_DIR: '{gameDir}',
      LAUNCHER_GAME_DIR: '{gameDir}',
    },
    notes: 'leonida.exe run <游戏主程序> --execute：显式传 exe，不再询问游戏目录；游戏目录同时经 LEONIDA_GAME_DIR 传入。',
  },
  'onlymoisties/gta6-boottest': {
    argsTemplate: ['{gameExe}'],
    // boot-test harness takes only the exe path.
    supportsSet: false,
    notes: 'harness 直接接收游戏主程序路径。',
  },
};

/**
 * Ports whose cache variable is not the family default (e.g. a Victory-family
 * name on a port that actually reads SCARLETT_*).
 */
const LAUNCH_CACHE_ENV = {
  'zigzagboi1/scarlettport': ['SCARLETT_CACHE_DIR'],
  // leonida honours LEONIDA_CACHE_DIR for both `translate --warm` and `run`;
  // its toml cache_dir is ignored when the variable is set, so the launcher
  // always passes the chosen cache folder this way.
  'projectleonidal/leonida': ['LEONIDA_CACHE_DIR'],
};

/**
 * GUI-only ports cannot receive a game path on the command line, so they get it
 * through the environment variable their family documents.
 */
const GAME_ENV = {
  victory: 'VICTORY_GAME_DIR',
  'compat-layer': 'SCARLETT_GAME_DIR',
  recomp: 'LEONIDA_GAME_DIR',
};

/**
 * Ports that cannot start GTA VI at all. Saying so up front is kinder than
 * letting the user press 启动 and watch a launcher window appear and exit: the
 * reason is in each project's own README, and it will not change by tuning argv.
 */
const PORT_CAVEAT = {
  'californiaalmonds/openscarlett':
    '注意：该端口目前无法启动 GTA VI —— README 明确「大型 3A 游戏尚不可玩」，run 会走到 APC 注入后因缺少 shim DLL 退出（0xC0000135）。启动按钮会走到它能走的最远处并在控制台留下原因。',
  'edupode/anyxboxseries':
    '注意：这个端口跑不了 GTA VI —— 游戏依赖 xmem.dll 等 Xbox 运行时 DLL，而它没有对应 shim（实测 wsx_startup_trace 启动游戏即 0xC0000135 STATUS_DLL_NOT_FOUND）。启动按钮会用 --build 指向游戏目录，只做加载器/D3D12 桥接自检。',
  'loopersalty/anyxboxx':
    '注意：该端口需要自己的源码仓库（clone）—— 它只发布 anyxboxx-launcher.exe 一个文件，必须放在 clone 目录里才能启动。启动器的「clone 目录」卡片可以选文件夹或直接解压 zip，选定后会通过 ANYXBOXX_REPO 告诉它仓库在哪；首次启动会用 cargo 现场编译引擎，需要 Rust 与 MSVC 生成工具。',
  'jadeowaowa/scarlett-layer':
    '注意：该端口目前只有官方 GDK 示例能跑 —— loader.exe 会挂起启动目标、重写 import 并注入 scarlett_hook.dll，但注入完成后目标进程仍以 0xC0000135（找不到依赖 DLL）退出，上游尚无商业游戏完整运行报告。',
};

function launchNotes(v, launch, contract) {
  if (!launch) return '';
  const guiOnly = !(launch.argsTemplate || []).length && launch.supportsSet === false;
  const notes = launch.notes || '';
  const caveat = contract?.caveat || PORT_CAVEAT[v?.repo?.toLowerCase()] || '';
  if (!guiOnly) return [notes, caveat].filter(Boolean).join(' ');
  return `${notes ? notes + ' ' : ''}该端口只提供图形界面：启动器会把游戏目录与缓存路径通过环境变量传进去，其余参数请在它自己的窗口里调整。${caveat ? ' ' + caveat : ''}`;
}


function cacheKeys(block, family) {
  if (!block) return [];
  if (Array.isArray(block.cacheEnvKeys)) return block.cacheEnvKeys.filter(Boolean);
  if (block.cacheEnv) return [block.cacheEnv];
  const fallback = CACHE_ENV[family];
  return fallback ? [fallback] : [];
}

function main() {
  const scout = readJson(path.join(RESEARCH, 'adapters.json'));
  const catalog = readJson(path.join(RESEARCH, 'catalog.json'));
  if (!catalog || !Array.isArray(catalog.runners)) {
    console.error('缺少 research/catalog.json');
    process.exit(1);
  }
  const verified = new Map();
  for (const entry of scout?.adapters || []) {
    if (entry && entry.repo) verified.set(String(entry.repo).toLowerCase(), entry);
  }

  // Launch contracts that were watched working on a real machine. They outrank
  // every guess below (including LAUNCH_OVERRIDE), because the whole point is
  // that a copy of the launcher on someone else's PC starts the right program
  // without having to detect it first.
  const contracts = new Map();
  const contractDoc = readJson(path.join(RESEARCH, 'verified-launch.json'));
  for (const [repo, contract] of Object.entries(contractDoc?.ports || {})) {
    if (repo && contract) contracts.set(repo.toLowerCase(), contract);
  }

  // release probes (fallback only)
  const probes = new Map();
  const cacheDir = path.join(RESEARCH, 'gh-cache');
  if (fs.existsSync(cacheDir)) {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith('.json') || name.startsWith('_')) continue;
      const probe = readJson(path.join(cacheDir, name));
      if (probe?.repo) probes.set(String(probe.repo).toLowerCase(), probe);
    }
  }

  const adapters = [];
  for (const runner of catalog.runners) {
    const repo = String(runner.repo || '');
    const key = repo.toLowerCase();
    const v = verified.get(key) || null;
    const probe = probes.get(key) || null;
    const family = (v?.family && v.family !== 'other' ? v.family : guessFamily(repo));

    let release = v?.release && Array.isArray(v.release.assets) && v.release.assets.length ? v.release : null;
    if (!release && probe?.tag) {
      release = {
        tag: probe.tag,
        name: probe.releaseName || '',
        publishedAt: probe.updated || '',
        page: probe.releaseUrl || '',
        assets: (probe.assets || [])
          .filter((a) => !/\.sha256$|sha256sums\.txt$/i.test(a.name))
          .map((a) => ({ name: a.name, size: parseSize(a.sizeText), url: a.url })),
      };
    }

    const rawLaunch = v?.launch || null;
    const launchOverride = LAUNCH_OVERRIDE[key] || null;
    const contract = contracts.get(key) || null;
    // A contract carries the whole launch story (entry, argv, env, preload), so
    // it can stand in even for a repo the scout never described.
    const launch = contract
      ? {
          ...(rawLaunch || {}),
          exe: contract.exe || rawLaunch?.exe || '',
          argsTemplate: contract.argsTemplate || [],
          alwaysArgs: contract.alwaysArgs || [],
          seriesArgs: contract.seriesArgs || [],
          envParams: contract.envParams || {},
          supportsSet: contract.supportsSet === true,
          guiOnly: contract.guiOnly === true,
          cacheEnvKeys: contract.cacheEnvKeys || [],
          notes: contract.notes || '',
        }
      : rawLaunch
        ? {
            ...rawLaunch,
            argsTemplate: launchOverride?.argsTemplate || rawLaunch.argsTemplate || [],
            seriesArgs: launchOverride?.seriesArgs || rawLaunch.seriesArgs || [],
            notes: launchOverride?.notes || rawLaunch.notes || '',
            supportsSet:
              launchOverride?.supportsSet !== undefined
                ? launchOverride.supportsSet
                : rawLaunch.supportsSet !== undefined
                  ? rawLaunch.supportsSet
                  : (launchOverride?.argsTemplate || rawLaunch.argsTemplate || []).length > 0,
          }
        : null;

    const deployable = Boolean(v?.deployable && release && launch?.exe);
    const skipReason = deployable
      ? ''
      : v?.skipReason || (release ? '有产物但尚未适配启动方式' : '未发布可直接部署的构建产物（无 Release 产物）');

    adapters.push({
      repo,
      title: runner.title || v?.title || repo,
      family,
      familyLabel: FAMILY_LABEL[family] || family,
      deployable,
      confidence: v?.confidence || (deployable ? 'medium' : ''),
      skipReason,
      url: runner.url || `https://github.com/${repo}`,
      logo: runner.logo || '',
      status: runner.status || '',
      statusLabel: runner.statusLabel || '',
      stars: runner.stars || 0,
      summary: runner.summary || '',
      tags: runner.tags || [],
      release: release
        ? {
            tag: release.tag,
            name: release.name || '',
            publishedAt: release.publishedAt || '',
            page: release.page || '',
            assets: (release.assets || []).map((a) => ({
              name: a.name,
              size: a.size || 0,
              url: a.url,
              kind: a.kind || assetKind(a.name),
            })),
          }
        : null,
      deploy: {
        strategy: v?.deploy?.strategy || (release?.assets?.length === 1 && /\.exe$/i.test(release.assets[0].name) ? 'single-exe' : 'zip-extract'),
        targetSubdir: v?.deploy?.targetSubdir || `ports/${slug(repo)}`,
        stripRootDir: v?.deploy?.stripRootDir !== false,
        requiredFiles: v?.deploy?.requiredFiles || [],
        notes: v?.deploy?.notes || '',
      },
      launch: deployable
        ? {
            exe: launch.exe,
            argsTemplate: launch.argsTemplate || [],
            alwaysArgs: launch.alwaysArgs || [],
            seriesArgs: launch.seriesArgs || [],
            // Ports that read their picture knobs from the environment instead
            // of argv declare them here, so the shared panel still applies.
            envParams: launch.envParams || launchOverride?.envParams || {},
            supportsSet: launch.supportsSet !== false,
            guiOnly: contract ? contract.guiOnly === true : !(launch.argsTemplate || []).length && launch.supportsSet === false,
            cacheEnvKeys: contract?.cacheEnvKeys || LAUNCH_CACHE_ENV[key] || cacheKeys(launch, family),
            // A contract was copied off a machine where the port actually ran.
            // Marking it means the runtime stops second-guessing it with a fresh
            // probe — otherwise a copy of the launcher could "correct" a known
            // good argv back into a guess on someone else's PC.
            verified: Boolean(contract),
            // A self-test port verifies the translation toolchain and exits; it
            // never boots the title. The UI says so instead of promising a game.
            selfTest: contract?.selfTest === true,
            notes: launchNotes(v, launch, contract),
          }
        : null,

      preload: (() => {
        if (!deployable) return null;
        // A contract says what was actually watched writing a cache; a
        // `preload: null` in it means "this port has no working precompile",
        // which must not be papered over by a guess from the scout.
        if (contract && 'preload' in contract) {
          const pre = contract.preload;
          if (!pre) return null;
          return {
            exe: pre.exe,
            argsTemplate: pre.argsTemplate || [],
            supportsJobs: pre.supportsJobs !== false,
            supportsMode: pre.supportsMode !== false,
            cacheEnvKeys: pre.cacheEnvKeys || cacheKeys(pre, family),
            // Some ports take their paths from the environment only: ScarlettPort's
            // `prepare` rejects a positional game folder, so the contract records
            // the variables it does read.
            env: pre.env || {},
            notes: pre.notes || '',
          };
        }
        const override = PRELOAD_OVERRIDE[key];

        if (override) {
          return {
            exe: override.exe,
            argsTemplate: override.argsTemplate || [],
            supportsJobs: override.supportsJobs !== false,
            supportsMode: override.supportsMode !== false,
            cacheEnvKeys: cacheKeys(override, family),
            notes: override.notes || '',
          };
        }
        if (v?.preload?.exe && Array.isArray(v.preload.argsTemplate) && v.preload.argsTemplate.length) {
          return {
            exe: v.preload.exe,
            argsTemplate: v.preload.argsTemplate,
            supportsJobs: v.preload.supportsJobs !== false,
            supportsMode: v.preload.supportsMode !== false,
            cacheEnvKeys: cacheKeys(v.preload, family),
            notes: v.preload.notes || '',
          };
        }
        return null;
      })(),
      params: normaliseParams(v?.params),
      env: (() => {
        // Explicit override env wins over whatever the scout recorded: it is
        // what the port was actually observed to read (leonida: LEONIDA_GAME_DIR).
        // A verified contract wins over both, since it was copied off a running
        // machine.
        const env = { ...(v?.env || {}), ...(launchOverride?.env || {}), ...(contract?.env || {}) };
        // GUI-only ports get the game folder through the environment, because
        // there is no command line to carry it. Derive the prefix from the
        // cache variable the port actually reads (a Victory-family port may
        // still read SCARLETT_*).
        const guiOnly = deployable && !(launch.argsTemplate || []).length && launch.supportsSet === false;
        const portCacheKeys = LAUNCH_CACHE_ENV[key] || cacheKeys(launch, family);
        const prefix =
          portCacheKeys.length && /^SCARLETT_/.test(portCacheKeys[0])
            ? 'SCARLETT'
            : portCacheKeys.length && /^VICTORY_/.test(portCacheKeys[0])
              ? 'VICTORY'
              : GAME_ENV[family]
                ? GAME_ENV[family].replace(/_GAME_DIR$/, '')
                : '';
        if (guiOnly) {
          if (prefix && !env[`${prefix}_GAME_DIR`]) env[`${prefix}_GAME_DIR`] = '{gameDir}';
          // Neutral fallback every port can read, and which the log shows so the
          // user knows what the launcher handed over.
          if (!env.LAUNCHER_GAME_DIR) env.LAUNCHER_GAME_DIR = '{gameDir}';
        } else {
          // A port with a command line can still fail to receive the game path
          // in it (leonida used to be exactly that: `run --execute` with no
          // exe). Whenever the template names neither {gameExe} nor {gameDir},
          // hand the folder over in the environment too, so no port is left
          // asking the user where the game is.
          const template = JSON.stringify(launch.argsTemplate || []);
          const carriesPath = template.includes('{gameExe}') || template.includes('{gameDir}');
          if (!carriesPath) {
            if (prefix && !env[`${prefix}_GAME_DIR`]) env[`${prefix}_GAME_DIR`] = '{gameDir}';
            if (!env.LAUNCHER_GAME_DIR) env.LAUNCHER_GAME_DIR = '{gameDir}';
          }
        }
        return env;
      })(),
      evidence: v?.evidence || (release ? `GitHub Release ${release.tag}` : '未探测到 Release'),
    });
  }

  const doc = {
    schema: 2,
    generatedAt: new Date().toISOString(),
    source: {
      archive: 'https://vi.ramirinko.top/api/dashboard',
      archiveGeneratedAt: catalog.generatedAt || '',
      runners: catalog.runners.length,
      verified: verified.size,
      probes: probes.size,
    },
    adapters,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');

  const deployable = adapters.filter((a) => a.deployable);
  const byFamily = {};
  for (const a of adapters) byFamily[a.family] = (byFamily[a.family] || 0) + 1;
  console.log(`写入 ${path.relative(ROOT, OUT)}`);
  console.log(`  仓库 ${adapters.length} 个 · 可部署 ${deployable.length} 个 · 跳过 ${adapters.length - deployable.length} 个`);
  console.log(`  家族 ${JSON.stringify(byFamily)}`);
  for (const a of deployable) {
    console.log(`  ✓ ${a.repo}  ${a.release.tag}  ${a.launch.exe}  预编译=${a.preload ? '有' : '无'}  参数=${a.params.length}`);
  }
}

function guessFamily(repo) {
  if (/victory|kelvaroq|klbf|vice-tay|yuk1|karamelo/i.test(repo)) return 'victory';
  if (/scarlett|anybox|xbox|gdkscarlett|tombox|tuxbox|percy|scarlettx|openscarlett|anyps5|seriesx/i.test(repo)) return 'compat-layer';
  if (/recomp|americas|leonida|five-star|g6/i.test(repo)) return 'recomp';
  if (/emulator|xemu|xenia/i.test(repo)) return 'emulator';
  if (/launcher|i95|neonbridge|tool/i.test(repo)) return 'tool';
  return 'other';
}

function assetKind(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.7z')) return '7z';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tar.gz';
  if (lower.endsWith('.exe') || lower.endsWith('.msi')) return 'exe';
  if (lower.endsWith('.rar')) return 'rar';
  return 'other';
}

function parseSize(text) {
  const m = /([\d.]+)\s*(B|KB|MB|GB)/i.exec(String(text || ''));
  if (!m) return 0;
  const mult = { B: 1, KB: 1024, MB: 1048576, GB: 1073741824 }[m[2].toUpperCase()] || 1;
  return Math.round(Number(m[1]) * mult);
}

main();
