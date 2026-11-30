// Offline checks for the automatic port-profile detector.
//
// The detector is the answer to "every repository launches differently": it reads
// a deployed port's own layout, its --help grammar and the environment names baked
// into its image, then hands the launch engine a normal adapter. These tests pin
// the parser behaviour and the merging rules so a manifest can never be worsened.

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseHelp,
  parseSubHelp,
  scanEnvNames,
  scanFlags,
  pickPrefix,
  deriveLaunchArgs,
  deriveSeriesArgs,
  derivePreload,
  deriveEnvParams,
  effectiveAdapter,
  scriptTakesGameArg,
  ps1GameParam,
  pickWrapper,
  ProfileStore,
  PROFILE_VERSION,
} = require('../src/main/engine/profile');

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

// Trimmed but structurally faithful `--help` pages (clap style).
const LEONIDA_HELP = `
Leonida Legacy, build 800

Usage: leonida.exe <COMMAND>

Commands:
  version       Print version information
  inspect       Inspect a title without executing it
  translate     Translate shaders ahead of time
  run           Run a title
  config        Show or change configuration
  dlss-check    Check DLSS availability
  help          Print this message

Options:
  -h, --help     Print help
  -V, --version  Print version
`;

const LEONIDA_RUN_HELP = `
Run a title

Usage: leonida.exe run [OPTIONS] [EXE] [-- <TITLE_ARGS>...]

Arguments:
  [EXE]  Title executable; defaults to the one in the game folder

Options:
      --unimplemented <UNIMPLEMENTED>  [default: trap] [possible values: trap, zero]
      --strict                         Fail on anything unimplemented
      --execute                        Start the title
      --console <CONSOLE>              [possible values: series-x, series-s]
  -h, --help                           Print help
`;

const LEONIDA_TRANSLATE_HELP = `
Translate shaders ahead of time

Usage: leonida.exe translate [OPTIONS] [PATHS]...

Arguments:
  [PATHS]...  Folders or files to translate

Options:
      --validate        Validate the translated shaders
      --pipelines       Warm the host pipelines as well
      --list            List the shaders
      --jobs <JOBS>     Worker threads [default: all logical cores]
      --warm <WARM>     Warm only the hashes listed in this file
  -h, --help            Print help
`;

const VICTORY_HELP = `
Usage: victory.exe <COMMAND>

Commands:
  inspect   Inspect the title
  shaders   Precompile shaders
  play      Play the title
  config    Configuration

Options:
  -h, --help  Print help
`;

const VICTORY_PLAY_HELP = `
Play the title

Usage: victory.exe play [OPTIONS] <EXE>

Arguments:
  <EXE>  Title executable

Options:
      --res <RES>              [default: 1440]
      --dlss <DLSS>            [default: off]
      --framegen <FRAMEGEN>
      --fps <FPS>              [default: 1000]
      --series-s               Use the Series S profile
      --set <NAME=VALUE>
  -h, --help                   Print help
`;

console.log('parseHelp');

test('reads usage, program and subcommands', () => {
  const g = parseHelp(LEONIDA_HELP);
  assert.strictEqual(g.program, 'leonida.exe');
  assert.strictEqual(g.ok, true);
  const names = g.commands.map((c) => c.name);
  assert.ok(names.includes('run'));
  assert.ok(names.includes('translate'));
});

test('reads root positionals and options', () => {
  const g = parseHelp(LEONIDA_RUN_HELP);
  assert.deepStrictEqual(g.root.positionals.map((p) => p.name), ['EXE']);
  const consoleOpt = g.root.options.find((o) => o.flag === '--console');
  assert.ok(consoleOpt, 'expected --console option');
  assert.deepStrictEqual(consoleOpt.values, ['series-x', 'series-s']);
});

test('captures execute-style switches', () => {
  const g = parseHelp(LEONIDA_RUN_HELP);
  assert.ok(g.root.options.some((o) => o.flag === '--execute'));
});

test('parseSubHelp keeps the subcommand name and its own positionals', () => {
  const g = parseSubHelp(VICTORY_PLAY_HELP, 'play');
  assert.strictEqual(g.name, 'play');
  assert.deepStrictEqual(g.positionals.map((p) => p.name), ['EXE']);
  assert.ok(g.options.some((o) => o.flag === '--series-s'));
});

test('tolerates an empty or garbage help page', () => {
  for (const text of ['', 'no usage here', 'Usage:\n\nOptions:\n']) {
    const g = parseHelp(text);
    assert.ok(Array.isArray(g.commands));
    assert.ok(Array.isArray(g.root.options));
  }
});

console.log('scanEnvNames / scanFlags');

test('finds SCREAMING_SNAKE environment names', () => {
  const names = scanEnvNames('set LEONIDA_GAME_DIR from env LEONIDA_CACHE_DIR and VICTORY_GAME_DIR');
  assert.ok(names.has('LEONIDA_GAME_DIR'));
  assert.ok(names.has('LEONIDA_CACHE_DIR'));
  assert.ok(names.has('VICTORY_GAME_DIR'));
});

test('drops noise constants', () => {
  const names = scanEnvNames('RUST_BACKTRACE D3D12_FEATURE VK_KHR_SWAPCHAIN LEONIDA_DLSS');
  assert.ok(!names.has('RUST_BACKTRACE'));
  assert.ok(!names.has('D3D12_FEATURE'));
  assert.ok(!names.has('VK_KHR_SWAPCHAIN'));
  assert.ok(names.has('LEONIDA_DLSS'));
});

test('scanFlags finds long options', () => {
  const flags = scanFlags('use --execute or --series-s, not --');
  assert.ok(flags.has('--execute'));
  assert.ok(flags.has('--series-s'));
  assert.ok(!flags.has('--'));
});

test('pickPrefix prefers the family owning *_GAME_DIR', () => {
  const names = new Set(['LEONIDA_DLSS', 'LEONIDA_GAME_DIR', 'LEONIDA_CACHE_DIR', 'OTHER_X']);
  assert.strictEqual(pickPrefix(names), 'LEONIDA');
});

console.log('derive*');

test('deriveLaunchArgs picks subcommand + exe positional + execute flag', () => {
  const root = parseHelp(LEONIDA_HELP);
  const sub = parseSubHelp(LEONIDA_RUN_HELP, 'run');
  const res = deriveLaunchArgs(root, [sub]);
  assert.deepStrictEqual(res.args, ['run', '{gameExe}', '--execute']);
  assert.strictEqual(res.cmd, 'run');
});

test('deriveLaunchArgs handles a root positional port', () => {
  const root = parseHelp('Usage: boot.exe [OPTIONS] <EXE>\n\nOptions:\n  -h, --help\n');
  const res = deriveLaunchArgs(root, []);
  assert.deepStrictEqual(res.args, ['{gameExe}']);
});

test('deriveLaunchArgs returns null for a GUI-only port', () => {
  const root = parseHelp('Usage: launcher.exe [OPTIONS]\n\nOptions:\n  -h, --help\n');
  assert.strictEqual(deriveLaunchArgs(root, []), null);
});

test('deriveLaunchArgs falls back to a run/play subcommand without an exe slot', () => {
  const root = parseHelp(VICTORY_HELP);
  const sub = parseSubHelp('Usage: victory.exe play [OPTIONS]\n\nOptions:\n      --series-s\n  -h, --help\n', 'play');
  const res = deriveLaunchArgs(root, [sub]);
  assert.deepStrictEqual(res.args, ['play']);
});

test('deriveSeriesArgs maps the console switch', () => {
  const sub = parseSubHelp(LEONIDA_RUN_HELP, 'run');
  assert.deepStrictEqual(deriveSeriesArgs([sub], []), ['--console', 'series-s']);
});

test('deriveSeriesArgs prefers the dedicated flag', () => {
  const sub = parseSubHelp(VICTORY_PLAY_HELP, 'play');
  assert.deepStrictEqual(deriveSeriesArgs([sub], []), ['--series-s']);
});

test('deriveSeriesArgs returns [] when unsupported', () => {
  const sub = parseSubHelp('Usage: x.exe run\n\nOptions:\n  -h, --help\n', 'run');
  assert.deepStrictEqual(deriveSeriesArgs([sub], []), []);
});

test('derivePreload maps translate --warm', () => {
  const root = parseHelp(LEONIDA_HELP);
  const sub = parseSubHelp(LEONIDA_TRANSLATE_HELP, 'translate');
  const pre = derivePreload([sub], root);
  assert.deepStrictEqual(pre.argsTemplate, ['translate', '--warm', 'all', '{gameDir}', '--jobs', '{jobs}']);
  assert.strictEqual(pre.mode, 'translate');
});

test('derivePreload prefers a shaders subcommand', () => {
  const root = parseHelp(VICTORY_HELP);
  const sub = parseSubHelp('Usage: victory.exe shaders [OPTIONS]\n\nOptions:\n      --jobs <JOBS>\n  -h, --help\n', 'shaders');
  const pre = derivePreload([sub], root);
  assert.deepStrictEqual(pre.argsTemplate, ['shaders', '{gameDir}', '--jobs', '{jobs}']);
});

test('derivePreload returns null when the port cannot prefill', () => {
  const root = parseHelp(VICTORY_HELP);
  const sub = parseSubHelp(VICTORY_PLAY_HELP, 'play');
  assert.strictEqual(derivePreload([sub], root), null);
});

test('deriveEnvParams maps picture settings onto discovered names', () => {
  const names = new Set([
    'LEONIDA_FULLSCREEN_RES',
    'LEONIDA_DLSS',
    'LEONIDA_FRAMEGEN',
    'LEONIDA_FSR_FRAMEGEN',
    'LEONIDA_FRAMEGEN_X',
    'LEONIDA_FRAME_INTERVAL_US',
  ]);
  const params = deriveEnvParams(names, 'LEONIDA');
  assert.strictEqual(params.LEONIDA_FULLSCREEN_RES, '{resLeonida}');
  assert.strictEqual(params.LEONIDA_DLSS, '{dlssLeonida}');
  assert.strictEqual(params.LEONIDA_FRAMEGEN, '{framegenOn}');
  assert.strictEqual(params.LEONIDA_FSR_FRAMEGEN, '{fsrFramegenOn}');
  assert.strictEqual(params.LEONIDA_FRAMEGEN_X, '{framegen}');
  assert.strictEqual(params.LEONIDA_FRAME_INTERVAL_US, '{fpsIntervalUs}');
});

test('deriveEnvParams ignores unrelated names', () => {
  const params = deriveEnvParams(new Set(['LEONIDA_MOUSE_SENS', 'LEONIDA_LOG']), 'LEONIDA');
  assert.deepStrictEqual(params, {});
});

console.log('effectiveAdapter');

const DECLARED = {
  repo: 'Some/Port',
  deployable: true,
  launch: {
    exe: 'port.exe',
    argsTemplate: ['run', '{gameExe}'],
    supportsSet: true,
    cacheEnvKeys: ['DECLARED_CACHE_DIR'],
    envParams: { DECLARED_RES: '{resLeonida}' },
  },
  env: { DECLARED_GAME_DIR: '{gameDir}' },
  preload: { exe: 'port.exe', argsTemplate: ['preload', '{gameDir}'], cacheEnvKeys: ['DECLARED_CACHE_DIR'] },
};

const PROFILE = {
  version: PROFILE_VERSION,
  repo: 'Some/Port',
  confidence: 0.9,
  entry: 'port.exe',
  prefix: 'PROBED',
  evidence: ['入口按评分选出', '从 --help 推导出 argv'],
  launch: {
    exe: 'port.exe',
    argsTemplate: ['play', '{gameExe}', '--execute'],
    alwaysArgs: [],
    supportsSet: false,
    guiOnly: false,
    envKeys: ['PROBED_GAME_DIR'],
    envParams: { PROBED_DLSS: '{dlssLeonida}' },
    cacheEnvKeys: ['PROBED_CACHE_DIR'],
    seriesArgs: ['--series-s'],
  },
  env: { PROBED_GAME_DIR: '{gameDir}' },
  preload: { exe: 'port.exe', argsTemplate: ['shaders', '{gameDir}', '--jobs', '{jobs}'], cacheEnvKeys: ['PROBED_CACHE_DIR'] },
};

test('declared values always win over the profile', () => {
  const eff = effectiveAdapter(DECLARED, PROFILE);
  assert.deepStrictEqual(eff.launch.argsTemplate, ['run', '{gameExe}']);
  assert.deepStrictEqual(eff.launch.cacheEnvKeys, ['DECLARED_CACHE_DIR']);
  assert.strictEqual(eff.launch.envParams.DECLARED_RES, '{resLeonida}');
  assert.ok(!eff.launch.envParams.PROBED_DLSS, 'probed picture params must not override a declared adapter');
  assert.strictEqual(eff.env.DECLARED_GAME_DIR, '{gameDir}');
  assert.strictEqual(eff.launch.detected.used, 'declared');
});

test('profile fills gaps in a declared adapter', () => {
  const sparse = { repo: 'Some/Port', deployable: true, launch: { exe: 'port.exe' }, env: {}, preload: null };
  const eff = effectiveAdapter(sparse, PROFILE);
  assert.deepStrictEqual(eff.launch.argsTemplate, ['play', '{gameExe}', '--execute']);
  assert.deepStrictEqual(eff.launch.seriesArgs, ['--series-s']);
  assert.deepStrictEqual(eff.launch.cacheEnvKeys, ['PROBED_CACHE_DIR']);
  assert.strictEqual(eff.launch.envParams.PROBED_DLSS, '{dlssLeonida}');
  assert.deepStrictEqual(eff.env, { PROBED_GAME_DIR: '{gameDir}' });
  assert.strictEqual(eff.preload.argsTemplate[0], 'shaders');
  assert.strictEqual(eff.preload.detected, true);
  assert.strictEqual(eff.launch.detected.used, 'profile');
});

test('profile never invents an entry point for a declared exe', () => {
  const eff = effectiveAdapter(DECLARED, PROFILE);
  assert.strictEqual(eff.launch.exe, 'port.exe');
  assert.strictEqual(eff.launch.detected.confidence, 0.9);
  assert.deepStrictEqual(eff.launch.detected.evidence, PROFILE.evidence);
});

test('a missing profile is a no-op', () => {
  const eff = effectiveAdapter(DECLARED, null);
  assert.strictEqual(eff, DECLARED);});

test('probed picture env is dropped when argv already carries it', () => {
  // VIctory-family ports take --res/--dlss/--framegen/--fps on the command line;
  // also exporting VICTORY_DLSS_MODE would be a second source of truth.
  const argvPort = {
    repo: 'Some/Victory',
    deployable: true,
    launch: { exe: 'victory.exe', argsTemplate: ['play', '{gameExe}', '--res', '{res}', '--dlss', '{dlss}'] },
    env: {},
    preload: null,
  };
  const eff = effectiveAdapter(argvPort, PROFILE);
  assert.deepStrictEqual(eff.launch.envParams, {});
});

test('probed picture env is kept for an argv-less port', () => {
  const guiPort = { repo: 'Some/Gui', deployable: true, launch: { exe: 'port.exe', argsTemplate: [] }, env: {}, preload: null };
  const eff = effectiveAdapter(guiPort, PROFILE);
  assert.strictEqual(eff.launch.envParams.PROBED_DLSS, '{dlssLeonida}');
});

console.log('ProfileStore');

test('round-trips through disk and reports freshness', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-profile-'));
  const file = path.join(dir, 'profiles.json');
  const portDir = path.join(dir, 'port');
  fs.mkdirSync(portDir);
  const exe = path.join(portDir, 'port.exe');
  fs.writeFileSync(exe, 'MZ');

  const store = new ProfileStore(file);
  assert.strictEqual(store.get('Some/Port'), null);
  store.set('Some/Port', { ...PROFILE, portDir });
  assert.strictEqual(store.get('Some/Port').entry, 'port.exe');
  assert.strictEqual(store.isFresh('Some/Port', portDir), true);
  assert.strictEqual(store.isFresh('Some/Port', path.join(dir, 'other')), false);

  // A deleted binary invalidates the cached profile.
  fs.unlinkSync(exe);
  assert.strictEqual(store.isFresh('Some/Port', portDir), false);

  // And it survives a reload from disk.
  const again = new ProfileStore(file);
  assert.strictEqual(again.get('Some/Port').prefix, 'PROBED');
  again.remove('Some/Port');
  assert.strictEqual(again.get('Some/Port'), null);
});

/* ------------------------------------------------------------------ */
/* regressions from real ports                                         */
/* ------------------------------------------------------------------ */

// A hand-rolled usage line writes positionals bare — `xvboot exec TITLE` — and
// spells the subcommand inline instead of in a Commands: table. Missing either
// half made the probe hand xvboot an empty argv, which it rejects with exit 2.
test('bare positionals and inline subcommands are parsed (xvboot shape)', () => {
  const text = [
    'Usage: xvboot exec TITLE [--allow-missing] [--trace]',
    '                   [--backend d3d11|d3d12|vulkan] [--console MODEL]',
    'Targets: Xbox One (Durango), Xbox Series X|S (Scarlett)',
  ].join('\n');
  const g = parseHelp(text);
  assert.strictEqual(g.subcommand, 'exec');
  assert.deepStrictEqual(g.root.positionals.map((p) => p.name), ['TITLE']);
  const plan = deriveLaunchArgs(g, []);
  assert.deepStrictEqual(plan.args, ['exec', '{gameExe}']);
});

// The victory forks gained `play` over time. An older clone answers it with
// exit code 2 and "error: unrecognized subcommand 'play'", which is exactly what
// cool_fox and PercyScarlett did — so the probe has to be allowed to overrule
// the manifest when the build proves it does not know the verb.
test('a declared subcommand the build does not have is corrected', () => {
  const declared = { ...DECLARED, launch: { ...DECLARED.launch, argsTemplate: ['play', '{gameExe}', '--fps', '{fps}'] } };
  const oldFork = {
    ...PROFILE,
    commands: ['inspect', 'census', 'shader-info', 'translate', 'run', 'config'],
    launch: { ...PROFILE.launch, argsTemplate: ['run', '{gameExe}', '--execute'] },
  };
  const eff = effectiveAdapter(declared, oldFork);
  assert.deepStrictEqual(eff.launch.argsTemplate, ['run', '{gameExe}', '--execute']);
  assert.strictEqual(eff.launch.detected.used, 'profile');
  assert.match(eff.launch.detected.corrected, /play/);
  assert.match(eff.launch.notes, /run \{gameExe\} --execute/);
});

test('a declared subcommand the build does have is left alone', () => {
  const declared = { ...DECLARED, launch: { ...DECLARED.launch, argsTemplate: ['play', '{gameExe}', '--fps', '{fps}'] } };
  const newFork = { ...PROFILE, commands: ['play', 'run', 'config'] };
  const eff = effectiveAdapter(declared, newFork);
  assert.deepStrictEqual(eff.launch.argsTemplate, ['play', '{gameExe}', '--fps', '{fps}']);
  assert.strictEqual(eff.launch.detected.used, 'declared');
  assert.ok(!eff.launch.detected.corrected);
});

test('a build with no subcommands cannot contradict the manifest', () => {
  const declared = { ...DECLARED, launch: { ...DECLARED.launch, argsTemplate: ['play', '{gameExe}'] } };
  const eff = effectiveAdapter(declared, { ...PROFILE, commands: [] });
  assert.deepStrictEqual(eff.launch.argsTemplate, ['play', '{gameExe}']);
});

// An argv belongs to the program that printed it. When the probe followed a
// wrapper to a different binary (xvalkyrie.exe -> xvboot.exe), keeping the
// declared exe would hand xvalkyrie's name to xvboot's command line.
test('probed argv brings its own program along', () => {
  const declared = {
    repo: 'Some/Port',
    deployable: true,
    launch: { exe: 'xvalkyrie.exe', argsTemplate: [] },
    env: {},
    preload: null,
  };
  const wrapped = { ...PROFILE, entry: 'xvboot.exe', launch: { ...PROFILE.launch, exe: 'xvboot.exe' } };
  const eff = effectiveAdapter(declared, wrapped);
  assert.strictEqual(eff.launch.exe, 'xvboot.exe');
  assert.deepStrictEqual(eff.launch.argsTemplate, ['play', '{gameExe}', '--execute']);
});

// `boot` boots a boot animation in kelvaroq-cli; `play` starts the title. Both
// take an image, so only the verb tells them apart.
test('play outranks boot when both take the title', () => {
  const grammar = { ok: true, program: 'kelvaroq-cli', subcommand: '', root: { positionals: [], options: [] }, commands: [] };
  const subs = [
    { name: 'boot', positionals: [{ name: 'IMAGE' }], options: [] },
    { name: 'play', positionals: [{ name: 'IMAGE' }], options: [{ flag: '--console', values: ['series-x', 'series-s'] }] },
    { name: 'inspect', positionals: [{ name: 'IMAGE' }], options: [] },
  ];
  const plan = deriveLaunchArgs(grammar, subs);
  assert.deepStrictEqual(plan.args, ['play', '{gameExe}']);
  assert.deepStrictEqual(deriveSeriesArgs(subs, []), ['--console', 'series-s']);
});

// KLBF Lab's play.ps1 takes the dump FOLDER and appends game_scarlett_master.exe
// itself; GTA6-BootTest's go.ps1 takes the EXECUTABLE and hands it to harness.
// Same parameter name, opposite meaning — guessing wrong starts nothing.
test('a ps1 -Game parameter is read as a folder when the script appends the exe', () => {
  const klbf = "param([string]$Game = '', [switch]$NoMenu)\n$exe = Join-Path $Game 'game_scarlett_master.exe'";
  assert.deepStrictEqual(ps1GameParam(klbf), { flag: '-Game', kind: 'dir' });
  const boot = "param([string]$Game = $env:GTA6_GAME_EXE)\n& \"$root\\bin\\harness.exe\" $Game";
  assert.deepStrictEqual(ps1GameParam(boot), { flag: '-Game', kind: 'exe' });
  assert.strictEqual(ps1GameParam('Write-Host hi'), null);
});

// A binary that refuses to start on its own ships a launcher script for a
// reason; the probe has to prefer the script over the binary.
test('a guarded binary hands over to its own wrapper script', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-guard-'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'victory.exe'), 'KLBF Lab starts only from its own launcher');
  fs.writeFileSync(
    path.join(dir, 'play.ps1'),
    "param([string]$Game = '', [switch]$NoMenu)\n$exe = Join-Path $Game 'game_scarlett_master.exe'\nVICTORY_GAME_DIR = $Game",
  );
  const scripts = [{ rel: 'play.ps1', abs: path.join(dir, 'play.ps1'), name: 'play.ps1' }];
  const wrapper = pickWrapper(dir, 'bin/victory.exe', scripts);
  assert.ok(wrapper, '没有选中包装脚本');
  assert.strictEqual(wrapper.rel, 'play.ps1');
  assert.deepStrictEqual(wrapper.args, ['-Game', '{gameDir}', '-NoMenu']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A batch file that accepts the title path carries extra arguments (stub dir,
// log dir, timeout, mode) that the binary's own --help never mentions.
test('a script that takes the game path wins over a binary with a grammar', () => {
  const adapter = {
    launch: { exe: 'bin/harness.exe', argsTemplate: ['{gameExe}'], supportsSet: false },
    env: {},
  };
  const profile = {
    entry: 'run.bat',
    confidence: 0.8,
    evidence: [],
    launch: {
      exe: 'run.bat',
      argsTemplate: ['{gameExe}'],
      alwaysArgs: [],
      supportsSet: false,
      guiOnly: false,
      cacheEnvKeys: [],
      envParams: {},
      seriesArgs: [],
    },
    env: {},
  };
  const eff = effectiveAdapter(adapter, profile);
  assert.strictEqual(eff.launch.exe, 'run.bat');
  assert.strictEqual(eff.launch.detected.used, 'profile');
});

// harness.exe takes the title but also wants stub dir, log dir, timeout and
// mode. A command line the launcher cannot complete is worse than the wrapper
// script that supplies all of it.
test('a binary needing positionals the launcher cannot fill yields to its script', () => {
  const grammar = {
    ok: true,
    program: 'harness',
    subcommand: '',
    root: { positionals: [{ name: 'exe' }, { name: 'stubdir' }, { name: 'logdir' }, { name: 'timeoutSec' }, { name: 'load_or_run' }], options: [] },
    commands: [],
  };
  const plan = deriveLaunchArgs(grammar, []);
  assert.deepStrictEqual(plan.args, ['{gameExe}']);
  assert.ok(plan.unfillable >= 3, `unfillable=${plan.unfillable}`);
  // A title-only positional leaves nothing unfilled.
  const simple = deriveLaunchArgs(
    { ok: true, program: 'xvalkyrie', subcommand: '', root: { positionals: [{ name: 'game_exe' }], options: [] }, commands: [] },
    [],
  );
  assert.strictEqual(simple.unfillable, 0);
});

console.log('');
if (failures.length) {
  console.log(`结果：${passed} 通过，${failures.length} 失败`);
  for (const f of failures) console.log(`  ✗ ${f.name}\n${f.err.stack}`);
  process.exit(1);
}
console.log(`全部通过（${passed} 项）`);
