// Verifies startPort() really swaps the GUI shell for the engine entry when a
// silent plan exists, expands {gameExe} in the plan args, and falls back to the
// GUI exe when the plan is unusable.
//
// The fake "ports" are copies of node.exe: the args template carries a -e script
// that prints which entry ran plus the arguments it received.
const fs = require('fs');
const path = require('path');
const { startPort } = require('../src/main/engine/launch');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-out', 'silent-port');
const GAME = 'G:\\GTA6\\game_scarlett_master.exe';

let pass = 0;
let fail = 0;
function check(label, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}${extra ? ` -> ${extra}` : ''}`);
  }
}

function makeJob() {
  const logs = [];
  const finishes = [];
  return {
    logs,
    finishes,
    log(text, level) { logs.push({ text: String(text), level: level || 'info' }); },
    attach() {},
    finish(state, result) { finishes.push({ state, result: result || {} }); },
  };
}

function fakeExe(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  fs.copyFileSync(process.execPath, target);
  return target;
}

// Prints "<tag> <argv...>" and exits.
function script(tag) {
  return `console.log(${JSON.stringify(tag)}, process.argv.slice(1).join(' '));`;
}

function run({ plan, exe, guiArgs, verified, env, selfTest }) {
  const job = makeJob();
  return new Promise((resolve) => {
    const res = startPort({
      job,
      adapter: { launch: { argsTemplate: guiArgs, cacheEnvKeys: [], verified: Boolean(verified), selfTest: Boolean(selfTest) }, env: env || {}, preload: null },
      settings: { params: { res: '1440', dlss: 'quality', framegen: 0, fgType: 'auto', fps: 1000, seriesS: false, extraSets: [], extraArgs: [] }, precompile: {} },
      installed: { portDir: OUT, exe },
      gameExe: GAME,
      cacheDir: '',
      silentPlan: plan,
    });
    let out = '';
    res.child.stdout.on('data', (d) => { out += d.toString(); });
    res.child.stderr.on('data', (d) => { out += d.toString(); });
    res.child.on('close', (code) => resolve({ res, job, out, code }));
  });
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fakeExe(OUT, 'Launcher Shell.exe');
  fakeExe(path.join(OUT, 'runtime'), 'engine.exe');
  const guiArgs = ['-e', script('GUI-SHELL'), '--', '{gameExe}'];

  console.log('静默启动：命中引擎入口');
  const a = await run({ plan: { ok: true, exe: 'runtime/engine.exe', args: ['-e', script('ENGINE'), '--', '{gameExe}', '--execute'], note: 'known' }, exe: 'Launcher Shell.exe', guiArgs });
  check('进程用引擎而不是外壳', /ENGINE/.test(a.out), a.out.trim());
  check('没有启动外壳', !/GUI-SHELL/.test(a.out), a.out.trim());
  check('{gameExe} 已展开', a.out.includes(GAME), a.out.trim());
  check('--execute 保留', a.out.includes('--execute'), a.out.trim());
  check('返回值标记 silent', a.res.silent === true);
  check('日志写明静默启动', a.job.logs.some((l) => /静默启动/.test(l.text)));
  check('退出码 0', a.code === 0, String(a.code));

  console.log('静默启动：入口缺失时回退外壳');
  const b = await run({ plan: { ok: true, exe: 'runtime/missing.exe', args: ['run', '{gameExe}'], note: 'known' }, exe: 'Launcher Shell.exe', guiArgs });
  check('回退到 GUI 外壳', /GUI-SHELL/.test(b.out), b.out.trim());
  check('回退有 warn 日志', b.job.logs.some((l) => l.level === 'warn' && /回退/.test(l.text)));

  console.log('静默启动：没有 plan 时走原逻辑');
  const c = await run({ plan: null, exe: 'Launcher Shell.exe', guiArgs });
  check('使用 GUI 外壳', /GUI-SHELL/.test(c.out), c.out.trim());
  check('silent 为 false', c.res.silent === false);
  check('GUI 参数里游戏路径已展开', c.out.includes(GAME), c.out.trim());

  // victory.exe is both the GUI shell and the CLI, so the silent plan points at
  // the same exe the adapter template already targets. In that case the full
  // template must survive; a bare "play <exe>" would drop every user setting.
  console.log('静默启动：入口与主程序相同时保留完整参数');
  fakeExe(OUT, 'victory.exe');
  const d = await run({
    plan: { ok: true, exe: 'victory.exe', args: ['play', '{gameExe}'], note: 'victory play <exe>' },
    exe: 'victory.exe',
    guiArgs: ['-e', script('CLI'), '--', '{gameExe}', '--res', '{res}', '--dlss', '{dlss}', '--fps', '{fps}'],
  });
  check('仍然用 CLI 入口', /CLI/.test(d.out), d.out.trim());
  check('保留 --res', /--res 1440/.test(d.out), d.out.trim());
  check('保留 --dlss', /--dlss quality/.test(d.out), d.out.trim());
  check('保留 --fps', /--fps 1000/.test(d.out), d.out.trim());
  check('没有退化成裸 play', !/play /.test(d.out), d.out.trim());
  check('日志说明沿用完整参数', d.job.logs.some((l) => /沿用完整参数/.test(l.text)), d.job.logs.map((l) => l.text).join('|'));

  // A verified contract names the program and argv that already ran on a real
  // machine. anyxboxseries regressed because the probe found the wrapper script
  // the port ships (Start-SignalRun.cmd, which hard-codes `--sample`, i.e. the
  // Signal Run self-test) and replaced the verified command line with it.
  console.log('静默启动：随包契约不会被探测到的包装脚本顶掉');
  fakeExe(path.join(OUT, 'bin'), 'wsx_bootstrap.exe');
  fs.mkdirSync(path.join(OUT, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(OUT, 'Start-SignalRun.cmd'), '@echo off\r\necho WRAPPER-SAMPLE\r\n', 'utf8');
  const e = await run({
    plan: { ok: true, strategy: 'script', exe: 'Start-SignalRun.cmd', args: [], note: '使用自带的命令行脚本启动' },
    exe: 'bin/wsx_bootstrap.exe',
    guiArgs: ['-e', script('CONTRACT'), '--', '--build', '{gameDir}'],
    verified: true,
  });
  check('仍然用契约里的程序', /CONTRACT/.test(e.out), e.out.trim());
  check('没有跑包装脚本', !/WRAPPER-SAMPLE/.test(e.out), e.out.trim());
  check('契约参数保留 --build', /--build/.test(e.out), e.out.trim());
  check('日志说明忽略探测入口', e.job.logs.some((l) => /启动契约/.test(l.text)), e.job.logs.map((l) => l.text).join('|'));
  check('返回值不再标记 silent', e.res.silent === false);

  // A toolchain self-test exits 0 by design. Without this marker the UI shows a
  // plain "done", which reads as "the game closed itself".
  console.log('静默启动：自检端口退出时说明原因');
  const f = await run({
    plan: { ok: true, exe: 'bin/wsx_bootstrap.exe', args: ['-e', script('SELFTEST'), '--', '--build', '{gameDir}'] },
    exe: 'bin/wsx_bootstrap.exe',
    guiArgs: ['-e', script('CONTRACT'), '--', '--build', '{gameDir}'],
    verified: true,
    selfTest: true,
  });
  const finished = f.job.finishes[f.job.finishes.length - 1] || {};
  check('自检退出被标记 selfTest', finished.result?.selfTest === true, JSON.stringify(finished));
  check('日志解释不会进游戏', f.job.logs.some((l) => /不会进入游戏/.test(l.text)), f.job.logs.map((l) => l.text).join('|'));
  check('自检仍按 done 收尾', finished.state === 'done', JSON.stringify(finished));

  // AnyXboxX ships a shell whose shipped contract is "run the shell", but the
  // shell rebuilds its engine with cargo and dies without the MSVC linker. The
  // clone's already-built engine must therefore outrank the contract.
  console.log('静默启动：clone 里的预编译引擎优先于随包契约');
  fakeExe(path.join(OUT, 'clone'), 'victory.exe');
  const g = await run({
    plan: { ok: true, strategy: 'clone-engine', exe: 'clone/victory.exe', args: ['run', '{gameExe}', '--execute'], note: 'clone 里的预编译引擎' },
    exe: 'bin/wsx_bootstrap.exe',
    guiArgs: ['-e', script('CONTRACT'), '--', '--build', '{gameDir}'],
    verified: true,
  });
  check('没有跑契约里的外壳', !/CONTRACT/.test(g.out), g.out.trim());
  check('真的换成了 clone 引擎', /clone[\\/]victory\.exe$/i.test(g.res.child.spawnfile || ''), g.res.child.spawnfile);
  check('引擎参数带游戏主程序', g.res.args.join(' ').includes(GAME), JSON.stringify(g.res.args));

  fs.rmSync(OUT, { recursive: true, force: true });
  console.log(fail === 0 ? `\n全部通过（${pass} 项）` : `\n失败 ${fail} 项 / 通过 ${pass} 项`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
