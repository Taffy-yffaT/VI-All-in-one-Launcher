'use strict';
/**
 * Offline regression test for the adapter manifest + engines.
 *
 *   node tools/test-all.js
 *
 * Checks, without touching the network:
 *   - every deployable adapter builds a launch argv / env
 *   - every adapter that advertises preload builds a precompile argv
 *   - adapters that advertise nothing stay empty instead of inventing flags
 *   - the manifest stays internally consistent (release assets, exe path, ...)
 */
const path = require('path');
const assert = require('assert');
const { AdapterRegistry } = require('../src/main/adapters');
const { buildLaunch, expandTemplate, guardHolds, resolvePortExe } = require('../src/main/engine/launch');
const { buildPrecompileArgs, precompileSupport, parsePortProgress } = require('../src/main/engine/precompile');
const { defaultDataDir } = require('../src/main/lib/paths');

const ROOT = path.resolve(__dirname, '..');
const dataDir = defaultDataDir();
const registry = new AdapterRegistry({
  bundledFile: path.join(ROOT, 'resources', 'adapters.json'),
  dataDir,
});
const all = registry.list();
const deployable = all.filter((a) => a.deployable);

const settings = {
  dataDir,
  gameDir: 'G:\\GTA6',
  gameExe: 'G:\\GTA6\\game_scarlett_master.exe',
  params: {
    res: '4k',
    dlss: 'balanced',
    framegen: 2,
    fgType: 'dlss',
    fps: 120,
    seriesS: true,
    framegenReady: true,
    extraSets: [{ name: 'VICTORY_MENU_DLSS', value: 'quality' }],
    extraArgs: ['--verbose'],
  },
  precompile: { cacheMode: 'shared', cacheDir: '', jobs: 8, mode: 'used', extraArgs: [] },
  installed: {},
};

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}: ${err.message}`);
  }
}

console.log(`清单：${all.length} 条，可部署 ${deployable.length} 条`);

// --- manifest sanity -------------------------------------------------------
check('每条都有 repo/title/family', () => {
  for (const a of all) {
    assert.ok(a.repo && a.repo.includes('/'), `repo 非法: ${a.repo}`);
    assert.ok(a.title, `${a.repo} 缺少 title`);
    assert.ok(a.family, `${a.repo} 缺少 family`);
  }
});
check('可部署条目必须有 release + launch.exe', () => {
  for (const a of deployable) {
    assert.ok(a.release && a.release.assets.length, `${a.repo} 没有产物`);
    assert.ok(a.launch && a.launch.exe, `${a.repo} 没有 launch.exe`);
    assert.ok(
      a.release.assets.some((x) => x.kind === 'zip' || x.kind === 'exe'),
      `${a.repo} 的产物里没有可解压/可直接运行的文件`
    );
  }
});
check('跳过条目必须给出原因', () => {
  for (const a of all.filter((x) => !x.deployable)) {
    assert.ok(a.skipReason && a.skipReason.length > 2, `${a.repo} 跳过但没有原因`);
    assert.strictEqual(a.launch, null, `${a.repo} 不可部署却带 launch`);
  }
});
check('preload 必须带 exe 与参数模板', () => {
  for (const a of deployable.filter((x) => x.preload)) {
    assert.ok(a.preload.exe, `${a.repo} preload 缺少 exe`);
    assert.ok(a.preload.argsTemplate.length, `${a.repo} preload 缺少参数`);
  }
});

// --- launch engine ---------------------------------------------------------
console.log('\n启动引擎：');
for (const a of deployable) {
  check(`${a.repo} 启动参数`, () => {
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    const built = buildLaunch({
      adapter: a,
      settings,
      installed,
      gameExe: settings.gameExe,
      cacheDir: 'C:\\cache',
    });
    assert.ok(Array.isArray(built.args), 'args 不是数组');
    assert.ok(!built.args.some((x) => x === '' || x === undefined), 'args 里有空项');
    if (a.launch.guiOnly) {
      assert.strictEqual(built.args.length, 0, 'GUI-only 端口不应带命令行参数');
      assert.ok(Object.keys(built.env).length > 0, 'GUI-only 端口应通过环境变量传目录');
    } else {
      assert.ok(built.args.length > 0, 'CLI 端口没有生成参数');
    }
    if (a.launch.supportsSet === false) {
      assert.ok(!built.args.includes('--set'), '不支持 --set 的端口不应追加 --set');
      assert.ok(built.notes.length > 0, '忽略 --set 时应给出说明');
    }
  });
}
check('模板占位符与条件参数', () => {
  const ctx = { res: '4k', framegen: 0, seriesS: '0' };
  assert.deepStrictEqual(expandTemplate(['--res', '{res}'], ctx), ['--res', '4k']);
  assert.deepStrictEqual(expandTemplate([{ when: 'framegen>0', args: ['--framegen', '{framegen}'] }], ctx), []);
  assert.deepStrictEqual(expandTemplate([{ when: 'res==4k', args: ['--hi'] }], ctx), ['--hi']);
  assert.strictEqual(guardHolds('framegen>0', ctx), false);
  assert.strictEqual(guardHolds('framegen>=0', ctx), true);
  assert.strictEqual(guardHolds('seriesS', ctx), false);
});

// --- precompile engine -----------------------------------------------------
console.log('\n预编译引擎：');
for (const a of deployable) {
  check(`${a.repo} 预编译`, () => {
    const support = precompileSupport(a);
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    if (!support.supported) {
      assert.strictEqual(a.preload, null, '不支持预编译却配置了 preload');
      assert.throws(
        () =>
          buildPrecompileArgs({
            adapter: a,
            settings,
            installed,
            gameExe: settings.gameExe,
            cacheDir: 'C:\\cache',
            repo: a.repo,
          }),
        /没有提供预编译/,
        '不支持的端口应抛错'
      );
      return;
    }
    const built = buildPrecompileArgs({
      adapter: a,
      settings,
      installed,
      gameExe: settings.gameExe,
      cacheDir: 'C:\\cache',
      repo: a.repo,
    });
    assert.strictEqual(
      path.relative(installed.portDir, built.exe).replace(/\\/g, '/'),
      a.preload.exe.replace(/\\/g, '/'),
      'exe 路径不对'
    );
    assert.ok(built.args.length > 0, '没有参数');
    assert.ok(!built.args.some((x) => x === ''), '参数里有空项');
    if (a.preload.supportsJobs) assert.ok(built.args.includes('--jobs'), '应追加 --jobs');
    if (a.preload.supportsMode) assert.ok(built.args.includes('--used'), '应追加 --used');
    for (const key of a.preload.cacheEnvKeys) {
      assert.strictEqual(built.env[key], 'C:\\cache', `${key} 未注入`);
    }
  });
}

// --- precompile argv hygiene ----------------------------------------------
// clap rejects a repeated single-value flag outright ("the argument '--jobs
// <JOBS>' cannot be used multiple times") and a zero job count ("number would
// be zero for non-zero type"), so the built argv must contain each flag once.
console.log('\n预编译参数：');
check('预编译参数里没有重复的开关', () => {
  for (const a of deployable) {
    if (!a.preload) continue;
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    const built = buildPrecompileArgs({
      adapter: a, settings, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache', repo: a.repo,
    });
    for (const flag of ['--jobs', '--used', '--all', '--warm']) {
      const n = built.args.filter((x) => x === flag).length;
      assert.ok(n <= 1, `${a.repo} 的 ${flag} 出现了 ${n} 次：${built.args.join(' ')}`);
    }
    const at = built.args.indexOf('--jobs');
    if (at >= 0) {
      const value = built.args[at + 1];
      assert.ok(/^\d+$/.test(String(value)) && Number(value) > 0, `${a.repo} 的 --jobs 值非法：${value}`);
    }
  }
});
check('额外参数里的重复开关会被去掉', () => {
  const doubled = { ...settings, precompile: { ...settings.precompile, jobs: 8, extraArgs: ['--jobs', '4'] } };
  for (const a of deployable) {
    if (!a.preload) continue;
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    const built = buildPrecompileArgs({
      adapter: a, settings: doubled, installed, gameExe: doubled.gameExe, cacheDir: 'C:\\cache', repo: a.repo,
    });
    const count = built.args.filter((x) => x === '--jobs').length;
    assert.ok(count <= 1, `${a.repo} 出现 ${count} 个 --jobs：${built.args.join(' ')}`);
  }
});

check('未设置并发数时不传 --jobs', () => {
  const noJobs = { ...settings, precompile: { ...settings.precompile, jobs: 0 } };
  for (const a of deployable) {
    if (!a.preload) continue;
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    const built = buildPrecompileArgs({
      adapter: a, settings: noJobs, installed, gameExe: noJobs.gameExe, cacheDir: 'C:\\cache', repo: a.repo,
    });
    assert.ok(!built.args.includes('--jobs'), `${a.repo} 在 jobs=0 时仍传了 --jobs：${built.args.join(' ')}`);
    assert.ok(!built.args.includes('0'), `${a.repo} 参数里混进了 0：${built.args.join(' ')}`);
  }
});

check('预编译进度能从各端口的真实输出里解析', () => {
  // Verbatim lines captured from the real binaries.
  const victory = parsePortProgress('19000 shaders in the cache, file 36 of 70 (51 %, 83 % of bytes), 45 s');
  assert.ok(victory && Math.abs(victory.pct - 83) < 0.5, `victory 应按字节算进度：${JSON.stringify(victory)}`);
  const leonida = parsePortProgress('warm-up      1000 shaders so far, 55 s');
  assert.ok(leonida && leonida.pct > 3 && leonida.pct < 12, `leonida 进度解析错：${JSON.stringify(leonida)}`);
  const scarlett = parsePortProgress('prepare step 2/3 pipelines');
  assert.ok(scarlett && Math.abs(scarlett.pct - 33.33) < 0.5, `ScarlettPort 阶段解析错：${JSON.stringify(scarlett)}`);
  const cached = parsePortProgress('1200 shaders in the cache, 1 s');
  assert.ok(cached && cached.pct > 0, '缓存计数没有解析');
  assert.strictEqual(parsePortProgress('some startup banner'), null, '无关行不应被当成进度');
  // Never backwards, never past the cap: the run wrapper clamps, the parser
  // only reports the raw percentage.
  assert.ok(victory.pct <= 100 && scarlett.pct <= 100, '解析出的百分比越界');
});

// --- ports that must carry the game path themselves ------------------------
// leonida asks for the game folder when nobody tells it; the manifest must hand
// the exe over on the command line (and the folder through the environment).
console.log('\n游戏路径传递：');
check('所有可部署端口都能拿到游戏路径', () => {
  for (const a of deployable) {
    const installed = { portDir: path.join('C:\\ports', a.repo.replace('/', '_')), exe: a.launch.exe };
    const built = buildLaunch({ adapter: a, settings, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
    const inArgs = built.args.some((x) => String(x).includes(settings.gameExe) || String(x).includes(settings.gameDir));
    const inEnv = Object.values(built.env).some((x) => String(x).includes(settings.gameDir));
    assert.ok(inArgs || inEnv, `${a.repo} 既没把游戏路径放进命令行，也没放进环境变量`);
  }
});
check('leonida 启动命令带主程序与游戏目录变量', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  assert.ok(a, '清单里没有 leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const built = buildLaunch({ adapter: a, settings, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
  assert.strictEqual(built.args[0], 'run');
  assert.ok(built.args.includes(settings.gameExe), '没有把游戏主程序传给 leonida');
  assert.ok(built.args.includes('--execute'), '没有 --execute');
  assert.strictEqual(built.env.LEONIDA_GAME_DIR, settings.gameDir);
  assert.strictEqual(built.env.LEONIDA_CACHE_DIR, 'C:\\cache');
});
check('leonida 的 Series S 档用 --console series-s', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const built = buildLaunch({ adapter: a, settings, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
  const at = built.args.indexOf('--console');
  assert.ok(at >= 0, '开启 Series S 后应带 --console');
  assert.strictEqual(built.args[at + 1], 'series-s');
});
check('leonida 预编译为 translate --warm all', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const built = buildPrecompileArgs({ adapter: a, settings, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache', repo: a.repo });
  assert.strictEqual(built.args[0], 'translate');
  assert.ok(built.args.includes('--warm') && built.args.includes('all'));
  assert.ok(built.args.includes(settings.gameDir), '预编译没把游戏目录传进去');
  assert.strictEqual(built.env.LEONIDA_CACHE_DIR, 'C:\\cache');
});

check('不支持 --set 的端口改为环境变量传开关', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const withSets = {
    ...settings,
    params: { ...settings.params, extraSets: [{ name: 'LEONIDA_DLSS', value: 'quality' }] },
  };
  const built = buildLaunch({ adapter: a, settings: withSets, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
  assert.ok(!built.args.includes('--set'), '不支持 --set 却仍然追加了');
  assert.strictEqual(built.env.LEONIDA_DLSS, 'quality', '开关没有落到环境变量');
  assert.ok(built.notes.some((n) => n.includes('LEONIDA_DLSS')), '没有说明改成了环境变量');
});

check('leonida 画面参数走环境变量', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const tuned = {
    ...settings,
    params: { ...settings.params, res: '4k', dlss: 'ultraperformance', framegen: 3, fgType: 'fsr', fps: 60 },
  };
  const built = buildLaunch({ adapter: a, settings: tuned, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
  assert.strictEqual(built.env.LEONIDA_FULLSCREEN_RES, '3840x2160');
  assert.strictEqual(built.env.LEONIDA_DLSS, 'performance', 'ultraperformance 应折叠到 performance');
  assert.strictEqual(built.env.LEONIDA_FSR_FRAMEGEN, '1', 'fgType=fsr 应开 FSR 帧生成');
  assert.strictEqual(built.env.LEONIDA_FRAMEGEN, '0', '不该同时开 DLSS 帧生成');
  assert.strictEqual(built.env.LEONIDA_FRAMEGEN_X, '3');
  assert.strictEqual(built.env.LEONIDA_FRAME_INTERVAL_US, '16667');
  assert.ok(!built.args.includes('--res'), 'leonida 不该收到 --res');
});

check('关闭帧生成时两个开关都为 0', () => {
  const a = deployable.find((x) => x.repo === 'ProjectLeonidaL/leonida');
  const installed = { portDir: 'C:\\ports\\leonida', exe: a.launch.exe };
  const off = { ...settings, params: { ...settings.params, framegen: 0 } };
  const built = buildLaunch({ adapter: a, settings: off, installed, gameExe: settings.gameExe, cacheDir: 'C:\\cache' });
  assert.strictEqual(built.env.LEONIDA_FRAMEGEN, '0');
  assert.strictEqual(built.env.LEONIDA_FSR_FRAMEGEN, '0');
});

check('适配器指定的程序优先于安装记录', () => {
  // Kelvaroq ships Kelvaroq.exe (desktop workspace) and kelvaroq-cli.exe (the
  // one that takes `play <exe>`). Detection corrects the entry to the CLI, and
  // the install record still names the shell: the shell must not be run with
  // the CLI's argv, or it reads "play" as a path.
  const fs = require('fs');
  const dir = path.join(dataDir, 'test-out', 'port-exe');
  fs.mkdirSync(dir, { recursive: true });
  const shell = path.join(dir, 'Kelvaroq.exe');
  const cli = path.join(dir, 'kelvaroq-cli.exe');
  for (const file of [shell, cli]) if (!fs.existsSync(file)) fs.writeFileSync(file, '');

  const adapter = { launch: { exe: 'kelvaroq-cli.exe', argsTemplate: ['play', '{gameExe}'] } };
  const installed = { portDir: dir, exe: 'Kelvaroq.exe' };
  assert.strictEqual(resolvePortExe(adapter, installed), cli, '应跑适配器纠正后的 CLI');

  // A manifest pointing at a file this release no longer ships still starts.
  const stale = { launch: { exe: 'gone.exe' } };
  assert.strictEqual(resolvePortExe(stale, installed), shell, '声明的程序不存在时回退安装记录');

  // No install record at all: hand back the declared path untouched, for the
  // caller to resolve against whatever port directory it is using.
  assert.strictEqual(resolvePortExe({ launch: { exe: 'kelvaroq-cli.exe' } }, null), 'kelvaroq-cli.exe');
});

// --- archive top-level folder handling --------------------------------------

check('压缩包顶层目录按声明的入口决定是否跳过', () => {
  const { planStripRoot } = require('../src/main/deploy');
  const fs = require('fs');
  const base = path.join(dataDir, 'test-out', 'strip-root');
  fs.rmSync(base, { recursive: true, force: true });

  // staging/wrap/leonida/leonida.exe with hint "leonida/leonida.exe" -> lift.
  const wrapped = path.join(base, 'wrapped', 'wrap');
  fs.mkdirSync(path.join(wrapped, 'leonida'), { recursive: true });
  fs.writeFileSync(path.join(wrapped, 'leonida', 'leonida.exe'), '');
  assert.deepStrictEqual(
    planStripRoot(path.join(base, 'wrapped'), 'leonida/leonida.exe', {}),
    { wrapper: 'wrap', lift: true },
    '入口在包装目录里时应跳过顶层目录',
  );

  // staging/leonida/leonida.exe with the same hint -> already correct.
  const flat = path.join(base, 'flat');
  fs.mkdirSync(path.join(flat, 'leonida'), { recursive: true });
  fs.writeFileSync(path.join(flat, 'leonida', 'leonida.exe'), '');
  assert.deepStrictEqual(
    planStripRoot(flat, 'leonida/leonida.exe', {}),
    { wrapper: 'leonida', lift: false },
    '入口已经对上时保留原结构',
  );

  // GUI-only port with no declared entry: a lone wrapper is packaging noise.
  const gui = path.join(base, 'gui', 'Launcher');
  fs.mkdirSync(gui, { recursive: true });
  assert.deepStrictEqual(
    planStripRoot(path.join(base, 'gui'), '', {}),
    { wrapper: 'Launcher', lift: true },
    '没有声明入口时压平单层目录',
  );

  // Several top-level entries -> never touched.
  const multi = path.join(base, 'multi');
  fs.mkdirSync(path.join(multi, 'a'), { recursive: true });
  fs.mkdirSync(path.join(multi, 'b'), { recursive: true });
  assert.deepStrictEqual(planStripRoot(multi, 'a/x.exe', {}), { wrapper: '', lift: false });

  // The manifest can opt out entirely.
  assert.deepStrictEqual(planStripRoot(path.join(base, 'wrapped'), 'leonida/leonida.exe', { deploy: { stripRootDir: false } }), { wrapper: '', lift: false });
});

console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
