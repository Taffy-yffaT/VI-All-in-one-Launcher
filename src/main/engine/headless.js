'use strict';
/**
 * Silent-launch detection.
 *
 * Every port is packaged differently. Some ship a pure CLI (`victory.exe play`),
 * some ship a GUI shell whose real engine sits next to it (ScarlettPort.exe is a
 * window around `runtime/ScarlettPort-Runtime.exe`), and some are GUI only.
 *
 * This module works out, per deployed port, whether there is a way to skip the
 * window and start the title directly. It never launches a game: the only
 * processes it starts are short `--help` probes.
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { isGuiExecutable } = require('./pe');

const PROBE_TIMEOUT_MS = 6000;
const MAX_PROBES = 5;
const MAX_HELP_CHARS = 8000;

/** Files that are never a launcher entry point. */
const CANDIDATE_SKIP = [
  /unins/i,
  /setup/i,
  /install/i,
  /crash/i,
  /report/i,
  /vc_?redist/i,
  /dxsetup/i,
  /updater?/i,
  /elevate/i,
  /notification/i,
];

/** Directory names that are never worth walking into. */
const DIR_SKIP = new Set(['node_modules', '.git', 'target', 'obj', 'bin64', 'debug', 'pdb']);

/** Hand-written knowledge for ports whose layout is known. */
const KNOWN = [
  {
    test: /scarlettport/i,
    rel: 'runtime/ScarlettPort-Runtime.exe',
    args: ['run', '{gameExe}', '--execute'],
    note: 'ScarlettPort.exe 只是窗口，runtime/ScarlettPort-Runtime.exe 才能无界面运行',
  },
  {
    test: /leonida/i,
    rel: 'leonida/leonida.exe',
    args: ['run', '{gameExe}', '--execute'],
    note: 'leonida.exe run <exe> --execute',
  },
  {
    test: /xsemu/i,
    rel: 'XSEmu.exe',
    args: ['run', '{gameExe}', '--execute'],
    note: 'XSEmu 自带命令行运行器',
  },
  {
    test: /percyscarlett/i,
    rel: 'PercyScarlett-runtime/victory.exe',
    args: ['play', '{gameExe}'],
    note: 'PercyScarlett 的运行时是 victory 同源 CLI',
  },
  {
    test: /victory|cool[_-]?fox|victory-nvidia/i,
    rel: 'victory.exe',
    args: ['play', '{gameExe}'],
    note: 'victory play <exe>',
  },
];

/**
 * Kill a probe and everything it started.
 *
 * A windowed program ignores `child.kill()` often enough that the old code left
 * a window behind on every timeout, which is what made the launcher look like it
 * was starting the same program over and over. `taskkill /T` takes the tree.
 */
function killTree(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true,
      });
      return;
    }
  } catch {
    /* fall through to the plain kill */
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}

/** Run `<exe> --help` and collect both streams. Never throws. */
function probeHelp(exe, { timeoutMs = PROBE_TIMEOUT_MS, args = ['--help'] } = {}) {
  return new Promise((resolve) => {
    // A windowed program does not write to a pipe: probing it opens its window
    // and blocks until the timeout. That is never worth it - a port whose entry
    // is a GUI shell is read from its image instead (see `imageHelp`).
    if (/\.exe$/i.test(exe) && isGuiExecutable(exe)) {
      return resolve({ ok: false, code: null, text: '', error: 'gui', skipped: true });
    }
    let done = false;
    let text = '';
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...payload, text: text.slice(0, MAX_HELP_CHARS) });
    };
    let child;
    try {
      child = spawn(exe, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: path.dirname(exe),
      });
    } catch (err) {
      return resolve({ ok: false, code: null, text: '', error: err.message });
    }
    const timer = setTimeout(() => {
      killTree(child);
      finish({ ok: false, code: null, error: 'timeout' });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (text.length < MAX_HELP_CHARS) text += d.toString();
    });
    child.stderr.on('data', (d) => {
      if (text.length < MAX_HELP_CHARS) text += d.toString();
    });
    child.on('error', (err) => finish({ ok: false, code: null, error: err.message }));
    child.on('close', (code) => finish({ ok: code === 0, code }));
  });
}

/**
 * Recover a usage page from a windowed program without running it.
 *
 * Rust and Go builds embed their help text as plain literals, so the image can
 * be searched for it. This is how a GUI-only port still contributes a grammar
 * (`xvalkyrie [TITLE]`) instead of forcing a window open.
 */
function imageHelp(abs, { bytes = 8 * 1024 * 1024 } = {}) {
  let text = '';
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return '';
    const fd = fs.openSync(abs, 'r');
    try {
      const size = Math.min(stat.size, bytes);
      const buf = Buffer.alloc(size);
      const read = fs.readSync(fd, buf, 0, size, 0);
      text = buf.subarray(0, read).toString('latin1');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
  const at = text.search(/Usage:\s*\S/);
  if (at < 0) return '';
  // The literal ends at the first byte that cannot appear in a help page.
  let end = at;
  while (end < text.length && end - at < MAX_HELP_CHARS) {
    const code = text.charCodeAt(end);
    if (code === 0 || (code < 9 && code !== 0) || (code > 13 && code < 32)) break;
    end += 1;
  }
  return text.slice(at, end).replace(/\0/g, '');
}

function scoreCandidate(rel, name) {
  let score = 0;
  if (/runtime|core|headless|cli|boot|loader|console|server|agent/i.test(name)) score += 30;
  if (/launcher|studio|gui|panel|setup|helper/i.test(name)) score -= 25;
  if (/^(runtime|bin|core)\//i.test(rel.replace(/\\/g, '/'))) score += 10;
  if (/\.(cmd|bat)$/i.test(name)) score += 5;
  if (!rel.includes('/') && !rel.includes('\\')) score += 5;
  return score;
}

/** Every plausible entry point under `portDir`, best first. */
function findCandidates(portDir, { maxDepth = 3 } = {}) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DIR_SKIP.has(entry.name.toLowerCase())) continue;
        walk(abs, depth + 1);
        continue;
      }
      if (!/\.(exe|cmd|bat)$/i.test(entry.name)) continue;
      if (CANDIDATE_SKIP.some((re) => re.test(entry.name))) continue;
      const rel = path.relative(portDir, abs).replace(/\\/g, '/');
      out.push({ rel, abs, ext: path.extname(entry.name).toLowerCase(), name: entry.name, score: scoreCandidate(rel, entry.name) });
    }
  };
  walk(portDir, 0);
  return out.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length);
}

/** Read a run's flags out of its help text. */
function planFromHelp(text) {
  const lower = String(text || '');
  if (!lower) return null;
  const hasExecute = /--execute/.test(lower);
  const hasRun = /(^|\s)run(\s|$)/m.test(lower);
  if (hasRun && (hasExecute || /--console/.test(lower))) {
    return { args: ['run', '{gameExe}', '--execute'], why: 'help 里有 run + --execute' };
  }
  if (/--game[-_]dir/.test(lower)) {
    return { args: ['--game-dir', '{gameDir}'], why: 'help 里有 --game-dir' };
  }
  if (/(^|\s)play(\s|$)/m.test(lower) && /<EXE>|EXE>/.test(lower)) {
    return { args: ['play', '{gameExe}'], why: 'help 里有 play <EXE>' };
  }
  for (const flag of ['--silent', '--headless', '--no-gui', '--nogui', '--quiet', '--batch']) {
    if (lower.includes(flag)) return { args: [flag], why: `help 里有 ${flag}` };
  }
  return null;
}

function existing(portDir, rel) {
  if (!rel) return '';
  const abs = path.resolve(portDir, rel);
  try {
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? abs : '';
  } catch {
    return '';
  }
}

/**
 * Work out how to start this port without its window.
 * @returns {Promise<{ok:boolean, strategy?:string, exe?:string, args?:string[], note?:string, reason?:string}>}
 */
async function detectSilentPlan({ portDir, exe, adapter, gameExe = '{gameExe}' } = {}) {
  const dir = String(portDir || '');
  if (!dir || !fs.existsSync(dir)) return { ok: false, reason: '端口目录不存在' };
  const base = path.basename(dir);
  const declared = adapter?.launch?.silent;
  if (declared && declared.exe) {
    const abs = existing(dir, declared.exe);
    if (abs) {
      return {
        ok: true,
        strategy: 'declared',
        exe: String(declared.exe).replace(/\\/g, '/'),
        args: Array.isArray(declared.argsTemplate) ? declared.argsTemplate.slice() : ['{gameExe}'],
        note: declared.note || '适配清单声明的静默入口',
      };
    }
  }

  for (const rule of KNOWN) {
    if (!rule.test.test(base)) continue;
    const abs = existing(dir, rule.rel);
    if (!abs) continue;
    return { ok: true, strategy: 'known', exe: rule.rel, args: rule.args.slice(), note: rule.note };
  }

  let probes = 0;
  const tryOne = async (rel) => {
    if (probes >= MAX_PROBES) return null;
    const abs = existing(dir, rel);
    if (!abs || !/\.exe$/i.test(abs)) return null;
    probes += 1;
    const res = await probeHelp(abs);
    // A windowed program never answers; read the usage page out of its image
    // instead of leaving its window open behind us.
    const text = res.text || (res.skipped ? imageHelp(abs) : '');
    if (!text) return null;
    const plan = planFromHelp(text);
    return plan ? { abs, plan, fromImage: Boolean(res.skipped) } : null;
  };

  // The program the launcher already points at may itself be the CLI.
  if (exe) {
    const hit = await tryOne(String(exe).replace(/\\/g, '/'));
    if (hit) {
      return {
        ok: true,
        strategy: 'self',
        exe: String(exe).replace(/\\/g, '/'),
        args: hit.plan.args,
        note: `端口主程序本身就是命令行工具（${hit.plan.why}）`,
        helpText: undefined,
      };
    }
  }

  for (const cand of findCandidates(dir).slice(0, 6)) {
    if (cand.ext === '.exe') {
      const hit = await tryOne(cand.rel);
      if (hit) {
        return {
          ok: true,
          strategy: 'probed',
          exe: cand.rel,
          args: hit.plan.args,
          note: `探测到可静默运行的入口（${hit.plan.why}）`,
        };
      }
    } else if (probes < MAX_PROBES) {
      // A .cmd/.bat wrapper is worth a try without probing it.
      return {
        ok: true,
        strategy: 'script',
        exe: cand.rel,
        args: [],
        note: '使用自带的命令行脚本启动',
      };
    }
  }

  return { ok: false, reason: '未找到可静默启动的入口（可能只有图形界面）' };
}

/** One-line Chinese summary for logs and the settings UI. */
function formatPlan(plan) {
  if (!plan || !plan.ok) return `没有可静默运行的入口：${(plan && plan.reason) || '未知原因'}`;
  const args = (plan.args || []).join(' ');
  return `静默启动：${plan.exe}${args ? ` ${args}` : ''}（${plan.strategy}）`;
}

module.exports = { detectSilentPlan, probeHelp, imageHelp, killTree, findCandidates, planFromHelp, KNOWN, formatPlan, CANDIDATE_SKIP };
