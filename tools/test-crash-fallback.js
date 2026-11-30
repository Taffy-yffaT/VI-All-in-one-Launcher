'use strict';
/**
 * Verifies the launch-crash handling that turns
 *   进程退出（代码 2147483651）
 * into an explained failure and one automatic Series S retry.
 *
 * The fake "port" is a copy of node.exe whose argv template is a `-e` script,
 * so the whole path (spawn -> close -> diagnosis -> retry) runs for real.
 *
 *   node tools/test-crash-fallback.js
 */
const fs = require('fs');
const path = require('path');
const {
  startPort,
  describeExitCode,
  scanVictoryLog,
  supportsSeriesS,
  hasSeriesS,
  withSeriesS,
} = require('../src/main/engine/launch');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'test-out', 'crash-port');
const LOGDIR = path.join(ROOT, 'test-out', 'victory-logs');
const GAME = 'G:\\GTA6\\game_scarlett_master.exe';
const BREAKPOINT = 2147483651;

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
  return {
    logs: [],
    log(text, level) { this.logs.push({ text: String(text), level: level || 'info' }); },
    attach() {},
    finish(state, result) { this.state = state; this.result = result; },
  };
}

function fakeExe(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  fs.copyFileSync(process.execPath, target);
  return target;
}

/**
 * adapterLaunch: the adapter's launch block. `body` is the JS that the fake
 * port runs, injected as a -e script, so exit codes are fully controlled.
 */
function run({ exe, body, seriesS, adapterLaunch }) {
  const job = makeJob();
  const launch = adapterLaunch || {
    argsTemplate: ['-e', body, '--', '{gameExe}', { when: 'seriesS', args: ['--series-s'] }],
    cacheEnvKeys: [],
  };
  return new Promise((resolve) => {
    startPort({
      job,
      adapter: { launch, env: {}, preload: null },
      settings: {
        params: { res: '1440', dlss: 'quality', framegen: 0, fgType: 'auto', fps: 1000, seriesS: Boolean(seriesS), extraSets: [], extraArgs: [] },
        precompile: {},
      },
      installed: { portDir: OUT, exe },
      gameExe: GAME,
      cacheDir: '',
      silentPlan: null,
    });
    const started = Date.now();
    const tick = setInterval(() => {
      if (job.state || Date.now() - started > 8000) {
        clearInterval(tick);
        resolve({ job });
      }
    }, 20);
  });
}

const VICTORY_TEMPLATE = [
  'play',
  '{gameExe}',
  '--res',
  '{res}',
  '--dlss',
  '{dlss}',
  '--fps',
  '{fps}',
  { when: 'seriesS', args: ['--series-s'] },
];

function writeVictoryLog(text, ageMs = 0) {
  fs.mkdirSync(LOGDIR, { recursive: true });
  const name = `victory-nvidia-play-${Date.now()}-${Math.floor(Math.random() * 9999)}.log`;
  const full = path.join(LOGDIR, name);
  fs.writeFileSync(full, text);
  const t = new Date(Date.now() - ageMs);
  fs.utimesSync(full, t, t);
  return full;
}

(async () => {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.rmSync(LOGDIR, { recursive: true, force: true });
  fakeExe(OUT, 'port.exe');

  console.log('退出码翻译：');
  const bp = describeExitCode(BREAKPOINT);
  check('0x80000003 有可读标题', /EXCEPTION_BREAKPOINT/.test(bp.title), JSON.stringify(bp));
  check('0x80000003 带提示', Boolean(bp.hint), JSON.stringify(bp));
  check('负数值也能识别', describeExitCode(-2147483645).title === bp.title);
  const av = describeExitCode(3221225477);
  check('0xC0000005 有可读标题', /ACCESS_VIOLATION/.test(av.title), JSON.stringify(av));
  check('未知异常码兜底成十六进制', /^0x[0-9A-F]+$/.test(describeExitCode(3221225490).title));
  check('普通非零码保留数字', describeExitCode(3).title.includes('3'));

  console.log('Series S 参数处理：');
  const adapterWithSeries = { launch: { argsTemplate: VICTORY_TEMPLATE, cacheEnvKeys: [] } };
  const adapterWithout = { launch: { argsTemplate: ['play', '{gameExe}'], cacheEnvKeys: [] } };
  check('识别支持 Series S 的仓库', supportsSeriesS(adapterWithSeries) === true);
  check('识别不支持 Series S 的仓库', supportsSeriesS(adapterWithout) === false);
  check('已带 --series-s 时判为存在', hasSeriesS(['play', 'x', '--series-s']) === true);
  check('未带时判为不存在', hasSeriesS(['play', 'x']) === false);
  const injected = withSeriesS(['play', 'x', '--fps', '1000']);
  check('--series-s 插到 --fps 之后', injected.join(' ') === 'play x --fps 1000 --series-s', injected.join(' '));
  check('重复注入不叠加', withSeriesS(injected).filter((a) => a === '--series-s').length === 1);
  check('没有 --fps 时追加到末尾', withSeriesS(['play', 'x']).join(' ') === 'play x --series-s');

  console.log('日志取证：');
  const fresh = writeVictoryLog(
    'INFO boot\nWARN victory_hle::modules::xmem: XMemVirtualAlloc refused size=6538919936 kind=0x42000 flags=0x23 error=内存资源不足 (os error 8)\n' +
      "INFO the title asks the system's memory status total_mb=13824 available_mb=8291 load=40\n"
  );
  const ev = scanVictoryLog(Date.now() - 60000, LOGDIR);
  check('找到新日志', Boolean(ev), String(ev));
  check('解析出申请大小 MB', ev && ev.refusedMb === 6236, ev && String(ev.refusedMb));
  check('解析出池总量与可用', ev && ev.totalMb === 13824 && ev.availableMb === 8291, ev && `${ev.totalMb}/${ev.availableMb}`);
  check('返回日志文件路径', ev && ev.file === fresh);
  const stale = writeVictoryLog('WARN XMemVirtualAlloc refused size=1048576 error=x\n', 30 * 60 * 1000);
  check('过旧日志被跳过', scanVictoryLog(Date.now() - 5000, LOGDIR)?.file !== stale);
  check('目录不存在时返回 null', scanVictoryLog(Date.now(), path.join(OUT, 'nope')) === null);

  console.log('自动降级（Series X 崩溃 -> Series S 重试）：');
  const a = await run({ exe: 'port.exe', body: 'process.exit(2147483651)', seriesS: false });
  const aTexts = a.job.logs.map((l) => l.text).join('\n');
  check('日志解释为断点异常', /EXCEPTION_BREAKPOINT/.test(aTexts), aTexts.slice(-400));
  check('触发自动降级', /自动降级/.test(aTexts), aTexts.slice(-400));
  check('重试时带上了 --series-s', a.job.logs.some((l) => /参数：/.test(l.text) && /--series-s/.test(l.text)), aTexts.slice(-400));
  check('最终失败并标记已重试', a.job.state === 'failed' && a.job.result?.seriesSRetry === true, JSON.stringify(a.job.result));
  check('失败结果带可读标题', Boolean(a.job.result?.title), JSON.stringify(a.job.result));

  console.log('已是 Series S 档时不再重试：');
  const b = await run({ exe: 'port.exe', body: 'process.exit(2147483651)', seriesS: true });
  const bTexts = b.job.logs.map((l) => l.text).join('\n');
  check('不触发自动降级', !/自动降级/.test(bTexts), bTexts.slice(-300));
  check('提示页面文件/内存建议', /页面文件|Series S/.test(bTexts), bTexts.slice(-300));

  console.log('不支持 Series S 的仓库不重试：');
  const c = await run({
    exe: 'port.exe',
    seriesS: false,
    adapterLaunch: { argsTemplate: ['-e', 'process.exit(2147483651)', '--', '{gameExe}'], cacheEnvKeys: [] },
  });
  const cTexts = c.job.logs.map((l) => l.text).join('\n');
  check('不触发自动降级', !/改用 Series S 档/.test(cTexts), cTexts.slice(-300));
  check('提示该仓库不支持开关', /不支持 Series S/.test(cTexts), cTexts.slice(-300));

  console.log('正常退出不误报：');
  const d = await run({ exe: 'port.exe', body: 'process.exit(0)', seriesS: false });
  check('退出码 0 判为完成', d.job.state === 'done', String(d.job.state));
  check('没有降级日志', !d.job.logs.some((l) => /自动降级/.test(l.text)));

  console.log('普通失败不误判为崩溃：');
  const e = await run({ exe: 'port.exe', body: 'process.exit(2)', seriesS: false });
  const eTexts = e.job.logs.map((l) => l.text).join('\n');
  check('退出码 2 判为失败', e.job.state === 'failed');
  check('不触发自动降级', !/自动降级/.test(eTexts), eTexts.slice(-200));

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.rmSync(LOGDIR, { recursive: true, force: true });
  console.log(fail === 0 ? `\n全部通过（${pass} 项）` : `\n失败 ${fail} 项 / 通过 ${pass} 项`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
