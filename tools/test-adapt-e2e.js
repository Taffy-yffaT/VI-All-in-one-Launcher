/**
 * End-to-end proof of automatic adaptation: take a real deployed port, strip
 * its manifest entry down to a bare minimum (no argsTemplate, no env, no
 * preload — i.e. a repository nobody has hand-adapted), and check that the
 * detector still reconstructs a working launch contract from the port itself.
 *
 * Run: node tools/test-adapt-e2e.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const { detectProfile, effectiveAdapter } = require('../src/main/engine/profile');
const { buildLaunch } = require('../src/main/engine/launch');

const DATA = path.join(process.env.LOCALAPPDATA || '', 'LauncherVI');
const settings = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8'));
const gameExe = settings.gameExe || 'G:\\GTA6\\game_scarlett_master.exe';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fail += 1;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

/** A manifest entry as it looks before anyone adapted it by hand. */
function bareAdapter(repo) {
  return {
    repo,
    family: 'recomp',
    familyLabel: '重编译',
    deployable: true,
    deploy: { strategy: 'release-asset' },
    launch: { exe: '', argsTemplate: [], alwaysArgs: [], supportsSet: true },
    preload: null,
    params: [],
    env: {},
  };
}

const CASES = [
  {
    repo: 'ProjectLeonidaL/leonida',
    expectArgs: ['run', '{gameExe}', '--execute'],
    expectCache: 'LEONIDA_CACHE_DIR',
    expectSeries: ['--console', 'series-s'],
  },
  {
    repo: 'trustno1-coder/VIctory-NVIDIA',
    expectArgs: ['play', '{gameExe}'],
    expectCache: 'VICTORY_CACHE_DIR',
    expectSeries: ['--series-s'],
  },
];

(async () => {
  for (const c of CASES) {
    const entry = settings.installed?.[c.repo];
    if (!entry?.portDir || !fs.existsSync(entry.portDir)) {
      console.log(`\n=== ${c.repo}: 未部署，跳过真机探测用例`);
      continue;
    }
    console.log(`\n=== ${c.repo}（清单被清空后重新探测）`);
    const profile = await detectProfile({
      repo: c.repo,
      portDir: entry.portDir,
      exe: '',
      adapter: bareAdapter(c.repo),
      deep: true,
    });

    check('探测出了入口程序', () => {
      assert.ok(profile.entry, 'entry 为空');
    });
    check(`推断出启动命令 ${JSON.stringify(c.expectArgs)}`, () => {
      assert.deepStrictEqual(profile.launch.argsTemplate, c.expectArgs);
    });
    check(`推断出缓存变量 ${c.expectCache}`, () => {
      assert.ok(
        (profile.launch.cacheEnvKeys || []).includes(c.expectCache),
        `实际 ${JSON.stringify(profile.launch.cacheEnvKeys)}`
      );
    });
    check(`推断出 Series S 开关 ${JSON.stringify(c.expectSeries)}`, () => {
      assert.deepStrictEqual(profile.launch.seriesArgs, c.expectSeries);
    });
    check('推断出预编译命令', () => {
      assert.ok(profile.preload?.argsTemplate?.length, '没有预编译命令');
    });
    check('置信度 ≥ 60%', () => {
      assert.ok(profile.confidence >= 0.6, `实际 ${profile.confidence}`);
    });
    check('证据链非空', () => {
      assert.ok(profile.evidence.length > 0);
    });

    // The decisive check: the reconstructed contract actually produces a
    // runnable command line, with no hand-written manifest data at all.
    const adapter = effectiveAdapter(bareAdapter(c.repo), profile);
    const built = buildLaunch({ adapter, settings, installed: entry, gameExe, cacheDir: path.join(DATA, 'cache') });
    check('清空清单后仍能拼出带游戏主程序的命令行', () => {
      assert.ok(built.args.includes(gameExe), `args=${JSON.stringify(built.args)}`);
      assert.ok(!built.args.includes('{gameExe}'), '占位符没有被替换');
    });
    check('清空清单后仍能传出游戏目录', () => {
      // Ports whose argv already carries the game executable do not need a
      // directory variable; only ports that cannot express it on the command
      // line have to be handed the directory through the environment.
      const argvCarriesGame = built.args.includes(gameExe);
      const gameDir = path.dirname(gameExe);
      const values = Object.values(built.env || {}).map((v) => String(v).toLowerCase());
      const envCarriesGame = values.includes(gameDir.toLowerCase());
      assert.ok(
        argvCarriesGame || envCarriesGame,
        `既没传主程序也没传目录：args=${JSON.stringify(built.args)} env=${JSON.stringify(built.env)}`
      );
    });
  }

  console.log(`\n结果：${pass} 通过，${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
