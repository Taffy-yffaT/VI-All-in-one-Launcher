'use strict';
/**
 * Launch-profile detection.
 *
 * Every port is packaged differently: one wants `victory.exe play <exe>`, one
 * wants `leonida.exe run <exe> --execute`, one only reads `LEONIDA_GAME_DIR`,
 * and one is a GUI shell that needs no arguments at all. Hand-writing an adapter
 * for each of them does not scale, so this module works the port out instead.
 *
 * Three independent signals are combined:
 *
 *   1. the layout   — which .exe/.cmd under the port directory is the entry point
 *   2. `--help`     — the command grammar: subcommands, positionals, flags
 *   3. binary text  — the environment variable names baked into the program
 *
 * Signal 3 is what makes this reliable: an emulator that reads
 * `LEONIDA_GAME_DIR` / `LEONIDA_CACHE_DIR` carries those literals in its own
 * image, so the launcher can learn a port's convention without a human writing
 * it down. Signal 2 then supplies the argv shape, and signal 1 picks the file.
 *
 * The result is a plain profile object that `effectiveAdapter()` folds into an
 * adapter, so the launch and precompile engines keep working unchanged.
 */
const fs = require('fs');
const path = require('path');

const { probeHelp, imageHelp, findCandidates } = require('./headless');
const { isGuiExecutable } = require('./pe');

const MAX_SCAN_BYTES = 48 * 1024 * 1024;
const MAX_PROBES = 4;
/** How many extra executables to try when the declared one answers nothing. */
const MAX_ALT_PROBES = 3;
const PROFILE_VERSION = 3;

/** Harnesses that ship next to a real port but never start the title. */
const PROBE_EXCLUDE =
  /^(test_|test-|sample_|bench_?|perf_?|demo_?|example_?)|(_test|_bench|_sample|_demo)\.exe$|^(dxc|fxc|dxil|dxcompiler|python|pythonw|node|npm|7z|unins|vc_redist|crash|report|setup|install|updater)/i;

/** Environment variables that belong to the toolchain, not to the port. */
const ENV_NOISE =
  /^(RUST|D3D12|D3DCOMPILER|COMMITTED|DXIL|VK_|VKD3D|NVAPI|AMD_|INTEL_|MESA_|WINE|PATH|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAM|SYSTEM|USER|PROCESSOR|NUMBER|COMPUTER|COMSPEC|WINDIR|HOMEDRIVE|HOMEPATH|PATHEXT|PSMODULE|DRIVERDATA|ALLUSERSPROFILE|PROGRAMDATA|__)/;

/** Suffixes that name a directory the port needs to be told about. */
const DIR_SUFFIX = /^(.+)_(GAME_DIR|GAME_PATH|GAME_ROOT|GAME_FOLDER|CACHE_DIR|CACHE_PATH|DATA_DIR|DATA_PATH|TITLE_DIR)$/;

/** Subcommands that mean "start the title". */
const RUN_WORDS = /^(play|run|launch|start|boot|execute|exec|go)$/i;

/**
 * Positional argument names that mean "the title's executable". Real help pages
 * spell this many ways — `EXE`, `TITLE`, `package_dir_or_config_or_exe` — so the
 * test is per token rather than against the whole name.
 */
const EXE_WORDS = /^(exe|game|title|program|binary|app|target|image)$/i;

function namesTheTitle(name) {
  const tokens = String(name || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return tokens.some((t) => EXE_WORDS.test(t));
}
/** Flags that turn a "prepare" subcommand into an actual start. */
const EXECUTE_FLAGS = ['--execute', '--run', '--launch', '--start', '--go', '--now'];

// Some builds refuse to start unless their own launcher script prepared the
// environment. They say so in a literal string inside the image.
const GUARD_TEXT =
  /starts? only from (its|the|their) own launcher|must be (started|launched|run) (only )?(from|by|via)|launch(ed)? (it )?(from|via) (its|the) own|run (it )?(through|via) (its|the) own launcher|please (start|launch) (it )?(from|via) (its|the) own/i;

/* ------------------------------------------------------------------ */
/* reading a binary                                                    */
/* ------------------------------------------------------------------ */

/** First `bytes` of a file as latin1, or '' when unreadable. */
function readHead(abs, bytes = MAX_SCAN_BYTES) {
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile()) return '';
    if (stat.size <= bytes) return fs.readFileSync(abs).toString('latin1');
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const read = fs.readSync(fd, buf, 0, bytes, 0);
      return buf.subarray(0, read).toString('latin1');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** Every SCREAMING_SNAKE env-var-looking literal in the image. */
function scanEnvNames(text) {
  const out = new Set();
  if (!text) return out;
  const re = /\b([A-Z][A-Z0-9]{1,31}(?:_[A-Z0-9]{1,32}){1,5})\b/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    if (ENV_NOISE.test(name)) continue;
    // A literal with three underscores is usually a constant, not a knob; keep
    // the ones whose tail looks like a path so `X_GAME_DIR` style stays.
    if (!DIR_SUFFIX.test(name) && name.split('_').length > 4) continue;
    out.add(name);
  }
  return out;
}

/** CLI flags embedded in the image, for ports whose --help prints nothing. */
function scanFlags(text) {
  const out = new Set();
  if (!text) return out;
  const re = /(?:^|[\s\x00"'[=])(--[a-z][a-z0-9]*(?:-[a-z0-9]+){0,3})(?=[\s\x00"'\]<,=]|$)/g;
  let m;
  while ((m = re.exec(text))) out.add(m[1]);
  return out;
}

/* ------------------------------------------------------------------ */
/* parsing --help                                                      */
/* ------------------------------------------------------------------ */

/**
 * Turn clap/argparse/plain help text into a small grammar.
 * @returns {{program:string, root:object, commands:Array, ok:boolean}}
 */
function parseHelp(text) {
  const src = String(text || '');
  const lines = src.split(/\r?\n/);
  const grammar = { program: '', root: { positionals: [], options: [] }, commands: [], ok: false };
  if (!src.trim()) return grammar;

  // --- Usage line(s): the argv shape of this invocation -------------------
  for (const line of lines) {
    const m = /^\s*Usage:\s*(.+)$/i.exec(line);
    if (!m) continue;
    grammar.ok = true;
    const tokens = m[1].trim().split(/\s+/);
    grammar.program = tokens[0] || '';
    const rest = tokens.slice(1);
    if (rest.length && /^[a-z][\w-]*$/.test(rest[0])) {
      grammar.subcommand = rest[0];
      grammar.root.positionals = parsePositionals(rest.slice(1));
    } else {
      grammar.root.positionals = parsePositionals(rest);
    }
    break;
  }

  // --- Indented usage table ------------------------------------------------
  // Hand-rolled help sometimes prints a bare "Usage:" and then one indented
  // line per subcommand, each starting with the program name:
  //   Usage:
  //     openscarlett run <package> [options]
  //     openscarlett probe <exe|dir>
  // Read those as the command list — that table is the whole grammar.
  if (!grammar.commands.length) {
    const at = lines.findIndex((l) => /^\s*Usage:\s*$/i.test(l));
    if (at >= 0) {
      let program = '';
      for (const raw of lines.slice(at + 1)) {
        if (!raw.trim()) {
          if (program) break; // blank line ends the table
          continue;
        }
        if (!/^\s{2,}\S/.test(raw)) break;
        const line = raw.trim();
        const words = line.split(/\s+/);
        if (!program && words.length) program = words[0];
        // Drop the program name, then read `<sub> <positionals…> [options]`.
        const rest = words[0] === program ? words.slice(1) : words;
        const sub = rest[0] || '';
        if (!/^[a-z][\w-]*$/.test(sub)) continue;
        const positionals = parsePositionals(rest.slice(1).filter((w) => !/^\[?--/.test(w)));
        grammar.commands.push({ name: sub, about: '', positionals, options: [] });
        if (!grammar.program) grammar.program = program;
        grammar.ok = true;
      }
    }
  }

  // --- "Commands:" table -------------------------------------------------
  let inCommands = false;
  let inOptions = false;
  for (const line of lines) {
    if (/^\s*Commands:\s*$/i.test(line)) {
      inCommands = true;
      inOptions = false;
      continue;
    }
    if (/^\s*(Options|Arguments|Global Options|Flags):\s*$/i.test(line)) {
      inOptions = true;
      inCommands = false;
      continue;
    }
    if (!line.trim()) {
      // A blank line closes a section only when the next one is a heading;
      // clap separates entries with blank lines inside a section, so keep both
      // flags as they are and let the pattern match decide.
      continue;
    }
    if (inCommands) {
      const m = /^\s{2,}([a-z][\w-]*)\s{2,}(\S.*)$/.exec(line);
      if (m && !/^(help|version)$/i.test(m[1])) {
        grammar.commands.push({ name: m[1], about: m[2].trim(), positionals: [], options: [] });
      }
    }
    if (inOptions) {
      const opt = parseOptionLine(line);
      if (opt) {
        const target = grammar.subcommand ? grammar.currentCommand || grammar.root : grammar.root;
        target.options.push(opt);
      }
    }
  }
  if (!grammar.subcommand) {
    // When the help shown is for a subcommand, its Options land on the root.
    grammar.root.options = grammar.root.options.slice();
  }
  return grammar;
}

function parsePositionals(tokens) {
  const out = [];
  for (const tok of tokens) {
    if (/^\[OPTIONS\]$/i.test(tok)) continue;
    if (tok === '--' || tok.startsWith('--<')) continue;
    if (/^[[<]/.test(tok)) {
      const m = /^([[<])([A-Za-z][\w-]*)([\]>])(\.\.\.)?$/.exec(tok);
      if (!m) continue;
      out.push({ name: m[2], required: m[1] === '<', variadic: Boolean(m[4]) });
      continue;
    }
    // Hand-rolled help pages (xvboot) write positionals bare: `xvboot exec TITLE`.
    // An all-caps word with no punctuation is a placeholder, not a literal.
    if (/^[A-Z][A-Z0-9_]{1,30}$/.test(tok)) {
      out.push({ name: tok, required: true, variadic: false });
    }
  }
  return out;
}

function parseOptionLine(line) {
  // clap/clap-derive right-aligns the description column, but an option without
  // a description (or a hand-rolled help page) ends the line right after the
  // value placeholder — both shapes are accepted.
  const m = /^\s*(?:-[A-Za-z](?:,\s*|\s+))?(--[a-z][\w-]*)(?:[\s=]+<([A-Z_]+)>)?(?:\s{2,}(.*))?$/.exec(line);
  if (!m) return null;
  const desc = m[3] || '';
  const values = /\[possible values:\s*([^\]]+)\]/.exec(desc);
  const def = /\[default:\s*([^\]]+)\]/.exec(desc);
  return {
    flag: m[1],
    value: m[2] || '',
    about: desc.replace(/\[[^\]]*\]/g, '').trim(),
    values: values ? values[1].split(',').map((v) => v.trim()) : [],
    def: def ? def[1].trim() : '',
  };
}

/** Sub-grammar for one subcommand, from `exe <cmd> --help`. */
function parseSubHelp(text, name) {
  const g = parseHelp(text);
  return {
    name,
    about: '',
    positionals: g.root.positionals,
    options: g.root.options,
    usage: g.program,
    ok: g.ok,
  };
}

/* ------------------------------------------------------------------ */
/* deriving an adapter from the signals                                */
/* ------------------------------------------------------------------ */

/**
 * A .cmd/.bat wrapper hides the real program. Follow the script to the first
 * executable it starts, so the env scan and the help probe see the engine
 * rather than the wrapper.
 */
function resolveScriptEntry(dir, rel) {
  const abs = path.resolve(dir, rel);
  const scriptDir = path.dirname(abs);
  let text = '';
  try {
    text = fs.readFileSync(abs, 'latin1');
  } catch {
    return null;
  }

  // A batch file usually does `set "X=%~dp0bin\\thing.exe"` and then starts
  // `"%X%"`. Expand those two forms before looking for a program name.
  const vars = new Map();
  const setRe = /set\s+"?([A-Za-z_][A-Za-z0-9_]*)=([^"\r\n]*)"?/gi;
  let sm;
  while ((sm = setRe.exec(text))) vars.set(sm[1].toUpperCase(), sm[2].trim());

  const expand = (raw, depth = 0) => {
    if (depth > 4) return raw;
    let out = raw
      .replace(/%~dp0/gi, `${scriptDir}\\`)
      .replace(/%~dpn0/gi, abs)
      .replace(/%~dp0\\?/gi, `${scriptDir}\\`);
    let changed = false;
    out = out.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (whole, name) => {
      const hit = vars.get(String(name).toUpperCase());
      if (hit === undefined) return whole;
      changed = true;
      return hit;
    });
    return changed ? expand(out, depth + 1) : out;
  };

  const tryPath = (raw) => {
    const cleaned = expand(raw)
      .replace(/^"|"$/g, '')
      .replace(/^[\\/]+/, '')
      .trim();
    if (!cleaned || !/\.exe$/i.test(cleaned)) return null;
    const candidates = path.isAbsolute(cleaned)
      ? [cleaned]
      : [path.resolve(scriptDir, cleaned), path.resolve(dir, cleaned)];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            rel: path.relative(dir, candidate).split(path.sep).join('/'),
            abs: candidate,
            fromScript: rel,
          };
        }
      } catch {
        /* keep looking */
      }
    }
    return null;
  };

  // Direct mentions: `"%~dp0bin\\x.exe"`, `"C:\\path\\x.exe"`, bare `x.exe`.
  const re = /"([^"\r\n]+\.exe)"|([A-Za-z0-9_.\\/%~:-]+\.exe)/gi;
  let m;
  while ((m = re.exec(text))) {
    const hit = tryPath(m[1] || m[2] || '');
    if (hit) return hit;
  }

  // Indirect mentions: `start "" "%ENGINE%"`. Resolve every variable that
  // points at a program and prefer the one the script actually starts.
  for (const [name, value] of vars) {
    if (!/\.exe/i.test(value)) continue;
    const started = new RegExp(`%${name}%`, 'i').test(text);
    const hit = tryPath(value);
    if (hit && started) return hit;
  }
  for (const [, value] of vars) {
    if (!/\.exe/i.test(value)) continue;
    const hit = tryPath(value);
    if (hit) return hit;
  }
  return null;
}

/** Pick the environment prefix the port uses for its own paths. */
/**
 * A batch/PowerShell wrapper can carry arguments the engine's own help page
 * never mentions: GTA6-BootTest's run.bat adds the stub folder, the log folder,
 * a timeout and a mode flag. When the script names the engine and takes the
 * game path as its first parameter, the script is the entry point.
 */
function scriptTakesGameArg(text) {
  if (!text) return null;
  // A preset name is not a game path: cool_fox's Play-VIctory.cmd compares
  // %~1 against "pareto-residency" and rejects anything else.
  if (/%~1"?\s*==\s*"[^"]*"/i.test(text) && !/%~1\s*\\[^"\r\n]*\.exe/i.test(text)) return null;
  // PercyScarlett's play.bat takes the dump FOLDER (`cd /d "%~1"` then
  // `"%~1\game_scarlett_master.exe"`); GTA6-BootTest's run.bat takes the EXE.
  const dirish = /cd\s+\/d\s+"?%~1/i.test(text) || /%~1\s*\\[^"\r\n]*\.exe/i.test(text);
  if (dirish) return { kind: 'dir', args: ['{gameDir}'] };
  if (/%[~]?1|%~dp0[^\r\n]*%1|\$args\b|Param\(\s*\$Game|\[string\]\$Game|\$Game\s*=/i.test(text) || /-Game\b/i.test(text)) {
    return { kind: 'exe', args: ['{gameExe}'] };
  }
  return null;
}

function scriptMentions(text, rel) {
  if (!text) return false;
  const base = String(rel).split('/').pop();
  const stem = base.replace(/\.exe$/i, '');
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`);
  return new RegExp(escaped, 'i').test(text);
}

/** Every wrapper script under the port, PowerShell included. */
function listScripts(dir, maxDepth = 3) {
  const out = [];
  const walk = (current, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (/^(node_modules|\.git|target|obj|bin64|debug|pdb)$/i.test(entry.name)) continue;
        walk(path.join(current, entry.name), depth + 1);
        continue;
      }
      if (!/\.(cmd|bat|ps1)$/i.test(entry.name)) continue;
      const abs = path.join(current, entry.name);
      out.push({ rel: path.relative(dir, abs).split(path.sep).join('/'), abs, name: entry.name });
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => a.rel.length - b.rel.length);
}

/**
 * Pick the wrapper script a port expects. Preference order:
 *  1. a script that names the engine and takes the game path itself,
 *  2. a .ps1 with a [string]$Game parameter,
 *  3. any script that names the engine.
 * Returns {rel, args} or null.
 */
function pickWrapper(dir, engineRel, scripts) {
  const scored = [];
  for (const c of scripts) {
    let text = '';
    try { text = fs.readFileSync(path.resolve(dir, c.rel), 'latin1'); } catch { continue; }
    const names = engineRel ? scriptMentions(text, engineRel) : false;
    const gameArg = scriptTakesGameArg(text);
    const takesGame = Boolean(gameArg);
    const gameSwitch = /\.ps1$/i.test(c.rel) ? ps1GameParam(text) : null;
    let score = 0;
    if (names) score += 20;
    if (takesGame) score += 15;
    if (gameSwitch) score += 12;
    if (/\.ps1$/i.test(c.rel)) score += 2;
    if (score <= 0) continue;
    const args = gameSwitch
      ? [gameSwitch.flag, gameSwitch.kind === 'dir' ? '{gameDir}' : '{gameExe}']
      : gameArg
        ? gameArg.args
        : [];
    // A script that offers a no-dialog switch gets it: the launcher runs it
    // hidden, so a setup window would look like a hang. -NoBuild is only safe
    // when the binary the script would build is already there.
    const quietNames = ['NoMenu', 'NoSetup', 'SkipSetup', 'Unattended'];
    if (engineRel && fs.existsSync(path.resolve(dir, engineRel))) quietNames.unshift('NoBuild');
    const quiet = quietNames.find((name) =>
      new RegExp('\\[switch\\]\\$' + name + '\\b', 'i').test(text),
    );
    if (quiet && args.length) args.push(`-${quiet}`);
    scored.push({ rel: c.rel, score, args, text });
  }
  scored.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length);
  return scored[0] || null;
}

/** PowerShell parameter blocks: [string]$Game, [switch]$NoMenu, ... */
function ps1GameParam(text) {
  if (!text) return null;
  const m = String(text).match(/\[string\]\$(Game|GameDir|GamePath|GameFolder)\b/i);
  if (!m) return null;
  // The same parameter name means two different things: KLBF Lab's play.ps1
  // wants the dump folder and appends game_scarlett_master.exe itself, while
  // GTA6-BootTest's go.ps1 wants the executable and hands it straight to the
  // harness. Tell them apart by whether the script joins the parameter with a
  // title executable.
  const dirish =
    new RegExp('Join-Path\\s+\\$' + m[1] + '\\b[^\\r\\n]*\\.exe', 'i').test(text) ||
    new RegExp('\\$' + m[1] + '\\s*\\+\\s*[\'"][^\'"]*\\.exe', 'i').test(text);
  return { flag: `-${m[1]}`, kind: dirish ? 'dir' : 'exe' };
}

function pickPrefix(envNames) {
  const counts = new Map();
  for (const name of envNames) {
    const m = DIR_SUFFIX.exec(name);
    if (!m) continue;
    counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  }
  if (!counts.size) return '';
  let best = '';
  let bestScore = -1;
  for (const [prefix, hits] of counts) {
    // Prefer a prefix that also owns a lot of other knobs: that is the app's
    // own namespace rather than a one-off alias.
    const owned = [...envNames].filter((n) => n.startsWith(`${prefix}_`)).length;
    const score = hits * 10 + Math.min(owned, 50);
    if (score > bestScore) {
      bestScore = score;
      best = prefix;
    }
  }
  return best;
}

/** Which argv shape starts the title, given a parsed grammar. */
function deriveLaunchArgs(grammar, subGrammars) {
  const all = [];
  if (grammar.root.positionals.some((p) => namesTheTitle(p.name))) {
    // A hand-rolled usage line can spell the subcommand inline —
    // `Usage: xvboot exec TITLE` — in which case it is part of the argv.
    const inline = grammar.subcommand && !/^\[/i.test(grammar.subcommand) ? grammar.subcommand : '';
    all.push({ cmd: inline, positionals: grammar.root.positionals, options: grammar.root.options, score: inline ? 30 : 20 });
  }
  for (const sub of subGrammars) {
    const hasExe = sub.positionals.some((p) => namesTheTitle(p.name));
    if (!hasExe) continue;
    let score = 30;
    if (RUN_WORDS.test(sub.name)) score += 20;
    // Not every "run the title" verb is equally good: `boot` in kelvaroq-cli
    // boots a boot animation, while `play` is the one that starts the title.
    if (/^(play|run|launch|execute|exec)$/i.test(sub.name)) score += 10;
    if (/^(boot|start|go)$/i.test(sub.name)) score -= 5;
    all.push({ cmd: sub.name, positionals: sub.positionals, options: sub.options, score });
  }
  // A single "Usage:" table sometimes carries the positionals on the command
  // row itself (`openscarlett run <package_dir_or_config_or_exe>`), and the
  // per-subcommand help is unavailable — those rows are just as good.
  if (!all.length) {
    for (const cmd of grammar.commands || []) {
      if (!cmd.positionals?.some((p) => namesTheTitle(p.name))) continue;
      let score = 25;
      if (RUN_WORDS.test(cmd.name)) score += 20;
      all.push({ cmd: cmd.name, positionals: cmd.positionals, options: cmd.options || [], score });
    }
  }
  // A subcommand called `play`/`run` that takes no exe but prepares+binds is
  // still the right entry when the title sits beside the program.
  if (!all.length) {
    for (const sub of subGrammars) {
      if (!RUN_WORDS.test(sub.name)) continue;
      all.push({ cmd: sub.name, positionals: sub.positionals, options: sub.options, score: 15 });
    }
  }
  if (!all.length) return null;
  all.sort((a, b) => b.score - a.score);
  const best = all[0];
  const args = [];
  if (best.cmd) args.push(best.cmd);
  // Positionals the probe cannot fill. `harness <exe> <stubdir> <logdir>
  // <timeoutSec> <load|run>` needs four more values besides the title, so the
  // binary alone is not a usable command line even though it does take one.
  const unfillable = best.positionals.filter(
    (p) => p.required !== false && !namesTheTitle(p.name),
  );
  if (best.positionals.some((p) => namesTheTitle(p.name))) args.push('{gameExe}');
  for (const flag of EXECUTE_FLAGS) {
    if (best.options.some((o) => o.flag === flag)) {
      args.push(flag);
      break;
    }
  }
  return { args, cmd: best.cmd, score: best.score, unfillable: unfillable.length };
}

/** Series S switch, if the port has one. */
function deriveSeriesArgs(subGrammars, rootOptions) {
  const pools = [...subGrammars.map((s) => s.options), rootOptions];
  for (const opts of pools) {
    if (opts.some((o) => o.flag === '--series-s')) return ['--series-s'];
  }
  for (const opts of pools) {
    const consoleOpt = opts.find((o) => o.flag === '--console');
    if (consoleOpt && consoleOpt.values.includes('series-s')) return ['--console', 'series-s'];
  }
  return [];
}

/** Preload command, if the port can fill its shader cache ahead of time. */
function derivePreload(subGrammars, grammar) {
  const byName = new Map(subGrammars.map((s) => [s.name.toLowerCase(), s]));
  const preload = byName.get('preload');
  if (preload) {
    const args = ['preload', '{gameDir}'];
    const jobs = preload.options.find((o) => o.flag === '--jobs');
    if (jobs) args.push('--jobs', '{jobs}');
    return { argsTemplate: args, mode: 'preload', note: '自带 preload 子命令：先翻译着色器再预热管线' };
  }
  const shaders = byName.get('shaders');
  if (shaders) {
    const args = ['shaders', '{gameDir}'];
    if (shaders.options.some((o) => o.flag === '--jobs')) args.push('--jobs', '{jobs}');
    return { argsTemplate: args, mode: 'shaders', note: '自带 shaders 子命令：把着色器全部翻译进缓存' };
  }
  const translate = byName.get('translate');
  if (translate && translate.options.some((o) => o.flag === '--warm')) {
    const args = ['translate', '--warm', 'all', '{gameDir}'];
    if (translate.options.some((o) => o.flag === '--jobs')) args.push('--jobs', '{jobs}');
    return { argsTemplate: args, mode: 'translate', note: 'translate --warm all：预翻译全部着色器（约数分钟）' };
  }
  if (grammar.commands.some((c) => /^(preload|shaders|warm)$/i.test(c.name))) {
    return null;
  }
  return null;
}

/** Panel value -> environment variable mappings the binary itself confirms. */
function deriveEnvParams(envNames, prefix) {
  const out = {};
  const has = (name) => envNames.has(name);
  const pick = (re) => [...envNames].find((n) => re.test(n));
  if (prefix) {
    const res = pick(new RegExp(`^${prefix}_(FULLSCREEN_)?RES(OLUTION)?$`));
    if (res) out[res] = '{resLeonida}';
    const dlss = pick(new RegExp(`^${prefix}_DLSS(_MODE)?$`));
    if (dlss) out[dlss] = '{dlssLeonida}';
    const fg = pick(new RegExp(`^${prefix}_FRAMEGEN$`));
    if (fg) out[fg] = '{framegenOn}';
    const fsr = pick(new RegExp(`^${prefix}_FSR_FRAMEGEN$`));
    if (fsr) out[fsr] = '{fsrFramegenOn}';
    const fgx = pick(new RegExp(`^${prefix}_FRAMEGEN_X$`));
    if (fgx) out[fgx] = '{framegen}';
    const fps = pick(new RegExp(`^${prefix}_FRAME_INTERVAL_US$`));
    if (fps) out[fps] = '{fpsIntervalUs}';
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* probing helpers                                                     */
/* ------------------------------------------------------------------ */

/** Run `--help` and the run/preload subcommand helps for one executable. */
async function probeGrammar(abs) {
  const grammar = { program: '', root: { positionals: [], options: [] }, commands: [], ok: false };
  const subGrammars = [];
  const top = await probeHelp(abs, { timeoutMs: 6000 });
  // A windowed program answers nothing: it opens a window and waits. Read the
  // usage page out of the image instead, so no stray window is left behind.
  const text = top.text || (top.skipped ? imageHelp(abs) : '');
  if (!text) return { grammar, subGrammars, text: '', fromImage: Boolean(top.skipped) };
  const parsed = parseHelp(text);
  if (parsed.ok) Object.assign(grammar, parsed);
  // Subcommand help needs a real console program; a GUI image only carries the
  // top-level page, which is enough to learn its positional shape.
  if (top.skipped) return { grammar, subGrammars, text, fromImage: true };
  const names = grammar.commands.map((c) => c.name);
  // Rank before slicing: the run subcommand can sit far down the list (play is
  // seventh on victory.exe), and probing everything would cost seconds per port.
  const wanted = [
    ...names.filter((n) => RUN_WORDS.test(n)),
    ...names.filter((n) => /^(preload|shaders|translate|warm)$/i.test(n)),
  ].slice(0, MAX_PROBES);
  for (const name of wanted) {
    const sub = await probeHelp(abs, { args: [name, '--help'], timeoutMs: 6000 });
    if (!sub.text) continue;
    const g = parseSubHelp(sub.text, name);
    if (g.ok || g.options.length) subGrammars.push(g);
  }
  return { grammar, subGrammars, text, fromImage: false };
}

/**
 * Some ports print no usage page but do complain about the arguments they got,
 * and that complaint is as good as a help page. `loader.exe` is the shape that
 * matters: run with no argv it says "Target executable not found: <cwd>", which
 * tells us the title is its first positional.
 */
function inferArgvFromError(text) {
  if (!text) return null;
  const body = String(text).slice(0, 4000);
  const wantsExe =
    /target executable not found|no (game|title|executable|image) (given|specified|provided)|missing (game|title|executable)|(game|title) (path|exe(cutable)?) (is )?required|usage:\s*\S+\s+<[^>]*(exe|title|game|image|path)/i.test(
      body,
    );
  if (!wantsExe) return null;
  // A usage line tells us the exact prefix; otherwise assume a bare positional.
  const usage = body.match(/usage:\s*([^\r\n]+)/i);
  const words = usage
    ? usage[1]
        .trim()
        .split(/\s+/)
        .filter((w) => !/^\[?options?\]?$/i.test(w) && !/^-/.test(w))
        .slice(1)
        .filter((w) => /^[<\[]/.test(w))
    : [];
  const prefix = words.filter((w) => !/^\[/.test(w)); // drop optional ones
  const flags = usage ? usage[1].match(/--[a-z][\w-]*/gi) || [] : [];
  const execFlag = flags.find((f) => /^--(execute|run|launch|start|go|now)$/i.test(f)) || '';
  const args = [...prefix, '{gameExe}'];
  if (execFlag) args.push(execFlag);
  return { args, source: 'error' };
}

/* ------------------------------------------------------------------ */
/* entry-point selection                                               */
/* ------------------------------------------------------------------ */

const ENTRY_BONUS = /runtime|core|headless|cli|boot|loader|console|server|agent/i;
const ENTRY_PENALTY = /launcher|studio|gui|panel|setup|helper|probe|trace|sample|test|bench|report|crash|unins|updater/i;

function rankEntry(cand, portDir) {
  let score = 0;
  if (ENTRY_BONUS.test(cand.name)) score += 30;
  if (ENTRY_PENALTY.test(cand.name)) score -= 40;
  if (/\.(cmd|bat)$/i.test(cand.name)) score += 4;
  if (!cand.rel.includes('/')) score += 6;
  score += Math.max(0, 12 - cand.rel.split('/').length * 3);
  return score;
}

/* ------------------------------------------------------------------ */
/* the detector                                                        */
/* ------------------------------------------------------------------ */

/**
 * Work out how to start a deployed port, and how to preload its caches.
 *
 * @param {{portDir:string, exe?:string, adapter?:object, repo?:string}} args
 * @returns {Promise<object>} profile
 */
async function detectProfile({ portDir, exe, adapter, repo = '', deep = true } = {}) {
  const dir = String(portDir || '');
  const profile = {
    version: PROFILE_VERSION,
    repo,
    portDir: dir,
    probedAt: new Date().toISOString(),
    confidence: 0,
    evidence: [],
    entry: '',
    launch: null,
    preload: null,
    env: {},
    commands: [],
    flags: [],
    envNames: [],
    prefix: '',
    reason: '',
  };
  if (!dir || !fs.existsSync(dir)) {
    profile.reason = '端口目录不存在';
    return profile;
  }

  // ---- signal 1: the layout -------------------------------------------
  const candidates = findCandidates(dir, { maxDepth: 3 }).map((c) => ({ ...c, score: rankEntry(c, dir) }));
  candidates.sort((a, b) => b.score - a.score);
  const declared = adapter?.launch?.exe ? String(adapter.launch.exe).replace(/\\/g, '/') : '';
  let entry = '';
  if (declared) {
    const abs = path.resolve(dir, declared);
    if (fs.existsSync(abs)) {
      entry = declared;
      profile.evidence.push(`适配清单声明的入口：${declared}`);
    }
  }
  if (!entry && exe) {
    const rel = String(exe).replace(/\\/g, '/');
    if (fs.existsSync(path.resolve(dir, rel))) {
      entry = rel;
      profile.evidence.push(`安装记录里的主程序：${rel}`);
    }
  }
  if (!entry && candidates.length) {
    entry = candidates[0].rel;
    profile.evidence.push(`目录里评分最高的可执行文件：${entry}`);
  }
  if (!entry) {
    profile.reason = '目录里没有可执行文件';
    return profile;
  }
  profile.entry = entry;

  // A .cmd/.bat wrapper is not the program: follow it, because the real engine
  // is what carries the env names and the --help grammar.
  let probeTarget = entry;
  if (/\.(cmd|bat)$/i.test(entry)) {
    const inner = resolveScriptEntry(dir, entry);
    if (inner) {
      profile.scriptEntry = entry;
      probeTarget = inner.rel;
      profile.evidence.push(`命令行脚本 ${entry} 启动的是 ${inner.rel}`);
      if (!profile.launch) profile.entry = inner.rel;
    }
  }
  profile.probeTarget = probeTarget;

  // ---- signals 2 and 3: grammar and image strings ---------------------
  // The manifest's entry is often the vendor's GUI shell (Kelvaroq.exe,
  // KLBF Lab.exe, scarlett_studio.exe). That shell does not answer --help and
  // carries none of the env names, while a CLI sibling next to it does all of
  // the work. So probe the primary target first and, when it tells us nothing
  // useful, walk the other plausible executables until one answers.
  const ranked = findCandidates(dir, { maxDepth: 3 })
    .map((c) => ({ ...c, rank: rankEntry(c, dir) }))
    .sort((a, b) => b.rank - a.rank || a.rel.length - b.rel.length);
  const probeOrder = [probeTarget];
  for (const c of ranked) {
    if (probeOrder.length >= 1 + MAX_ALT_PROBES) break;
    if (!/\.exe$/i.test(c.rel)) continue; // scripts were followed above
    if (PROBE_EXCLUDE.test(c.name)) continue; // test/sample/bench harnesses
    if (probeOrder.some((p) => p.toLowerCase() === c.rel.toLowerCase())) continue;
    probeOrder.push(c.rel);
  }

  const attempts = [];
  for (const rel of probeOrder) {
    const abs = path.resolve(dir, rel);
    if (!fs.existsSync(abs)) continue;
    const text = /\.exe$/i.test(abs) ? readHead(abs) : '';
    const attempt = {
      rel,
      abs,
      envNames: scanEnvNames(text),
      flags: scanFlags(text),
      grammar: null,
      subGrammars: [],
      plan: null,
      errorArgv: null,
    };
    if (deep && /\.exe$/i.test(abs)) {
      const probed = await probeGrammar(abs);
      attempt.grammar = probed.grammar;
      attempt.subGrammars = probed.subGrammars;
      attempt.plan = deriveLaunchArgs(probed.grammar, probed.subGrammars);
      attempt.errorArgv = inferArgvFromError(probed.text);
    }
    attempts.push(attempt);
    // A target that hands us a way to pass the game is the one we want; no
    // need to keep spawning its neighbours.
    if (attempt.plan?.args?.includes('{gameExe}') || attempt.errorArgv) break;
  }

  const chosen =
    attempts.find((a) => a.plan?.args?.includes('{gameExe}')) ||
    attempts.find((a) => a.errorArgv) ||
    attempts.find((a) => a.plan) ||
    attempts.find((a) => a.grammar?.ok) ||
    attempts.find((a) => a.envNames.size) ||
    attempts[0];
  if (!chosen) {
    profile.reason = '目录里没有可执行文件';
    return profile;
  }
  // The engine may refuse to run on its own. If its image says so, the entry
  // becomes the wrapper script instead of the binary.
  const chosenText = /.exe$/i.test(chosen.rel) ? readHead(path.resolve(dir, chosen.rel)) : '';
  if (GUARD_TEXT.test(chosenText)) {
    const guardMsg = (chosenText.match(GUARD_TEXT) || [''])[0];
    profile.evidence.push(`${chosen.rel} 拒绝独立启动（镜像里写着“${guardMsg.trim()}”）`);
    profile.guarded = true;
    const wrapper = pickWrapper(dir, chosen.rel, listScripts(dir));
    if (wrapper) {
      profile.scriptEntry = wrapper.rel;
      profile.entry = wrapper.rel;
      profile.wrapperArgs = wrapper.args;
      profile.evidence.push(`改用它自己的启动脚本 ${wrapper.rel}`);
      if (wrapper.args.length) profile.evidence.push(`脚本用 ${wrapper.args[0]} 接收游戏位置`);
    }
  }
  if (chosen.rel.toLowerCase() !== String(probeTarget).toLowerCase()) {
    profile.evidence.push(`声明的入口没有可用命令行，改用 ${chosen.rel}`);
    probeTarget = chosen.rel;
    profile.probeTarget = probeTarget;
    if (!profile.scriptEntry) profile.entry = probeTarget;
  }

  // Even when the manifest names the binary directly, a wrapper script in the
  // same folder may be the intended entry point: GTA6-BootTest's run.bat adds
  // the stub folder, log folder, timeout and mode that harness.exe requires.
  //
  // Only when the binary cannot start the title by itself, though. A script
  // that merely forwards the path (cool_fox's Play-VIctory.cmd, PercyScarlett's
  // play.bat) is worse than the binary's own grammar: those scripts expect a
  // preset name, not a game path, and the binary already takes one.
  // A binary whose own help asks for values the launcher cannot invent is not
  // the way in; its wrapper script is. That is how GTA6-BootTest's run.bat wins
  // over harness.exe, which wants stub dir, log dir, timeout and mode.
  const binaryCarriesTitle = (chosen.plan?.args || []).includes('{gameExe}') && !(chosen.plan?.unfillable > 0);
  if (!profile.guarded && !profile.scriptEntry && !binaryCarriesTitle) {
    const wrapper = pickWrapper(dir, chosen.rel, listScripts(dir));
    if (wrapper && wrapper.args.length && wrapper.score >= 35) {
      profile.scriptEntry = wrapper.rel;
      profile.entry = wrapper.rel;
      profile.wrapperArgs = wrapper.args;
      profile.evidence.push(`同名脚本 ${wrapper.rel} 负责补全参数，改用它启动`);
    }
  }

  const envNames = chosen.envNames;
  const flags = chosen.flags;
  profile.envNames = [...envNames].sort();
  profile.flags = [...flags].sort();
  const prefix = pickPrefix(envNames);
  profile.prefix = prefix;

  const env = {};
  if (prefix) {
    for (const suffix of ['GAME_DIR', 'GAME_PATH', 'GAME_ROOT', 'GAME_FOLDER', 'TITLE_DIR']) {
      const name = `${prefix}_${suffix}`;
      if (envNames.has(name)) {
        env[name] = '{gameDir}';
        profile.evidence.push(`镜像里读到 ${name}`);
        break;
      }
    }
  }
  if (envNames.has('LAUNCHER_GAME_DIR')) env.LAUNCHER_GAME_DIR = '{gameDir}';
  const cacheKeys = [];
  if (prefix) {
    for (const suffix of ['CACHE_DIR', 'CACHE_PATH', 'SHADER_CACHE_DIR']) {
      const name = `${prefix}_${suffix}`;
      if (envNames.has(name)) {
        cacheKeys.push(name);
        profile.evidence.push(`镜像里读到 ${name}`);
        break;
      }
    }
  }

  // ---- assemble the launch shape --------------------------------------
  const grammar = chosen.grammar || { program: '', root: { positionals: [], options: [] }, commands: [], ok: false };
  const subGrammars = chosen.subGrammars || [];
  if (grammar.ok) profile.evidence.push(`--help 解析成功（${grammar.commands.length} 个子命令）`);
  if (subGrammars.length) profile.evidence.push(`探测了 ${subGrammars.map((s) => s.name).join('、')} 的用法`);
  const plan = chosen.plan || chosen.errorArgv || deriveLaunchArgs(grammar, subGrammars);
  if (chosen.errorArgv) profile.evidence.push('从入口程序的报错里推出它需要一个主程序参数');
  const seriesArgs = deriveSeriesArgs(subGrammars, grammar.root.options);
  const supportsSet = subGrammars.some((s) => s.options.some((o) => o.flag === '--set'))
    || grammar.root.options.some((o) => o.flag === '--set');
  const envParams = deriveEnvParams(envNames, prefix);

  let argsTemplate = plan?.args || [];
  // A wrapper script already encodes the argv it wants (and any environment it
  // sets), so run the script itself rather than second-guessing it — unless the
  // script's real target turned out to have a usable grammar. KLBF Lab.cmd is
  // the case that matters: it always passes -Setup, so running it pops the setup
  // window on every start, while the victory.exe it launches takes `run <exe>`.
  // Three cases where the script, not the binary, is the entry point:
  //  - the binary refuses to run standalone (guarded builds),
  //  - the script takes the game path and adds arguments the binary needs
  //    (GTA6-BootTest's harness.exe wants stubs/logs/timeout too).
  // A wrapper that accepts the game path carries arguments the binary's own
  // help page never lists, so it stays the entry point even when the binary
  // does have a grammar.
  const scriptAsEntry = Boolean(profile.scriptEntry)
    && (profile.guarded || (profile.wrapperArgs || []).length > 0);
  const runScript = Boolean(profile.scriptEntry) && !plan && !profile.guarded;
  if (runScript) argsTemplate = [];
  const hasExeArg = argsTemplate.includes('{gameExe}');
  const hasDirArg = argsTemplate.includes('{gameDir}');
  if (!hasExeArg && !hasDirArg) {
    // No argv can carry the game: the port must read a variable instead. If the
    // image did not name one, still pass the conventional `<PREFIX>_GAME_DIR`
    // when we know the prefix — it costs nothing and is what the family uses.
    if (prefix && !env[`${prefix}_GAME_DIR`]) env[`${prefix}_GAME_DIR`] = '{gameDir}';
  }
  const finalArgs = profile.guarded && profile.wrapperArgs
    ? profile.wrapperArgs
    : scriptAsEntry && profile.wrapperArgs
      ? profile.wrapperArgs
      : argsTemplate;
  const guiOnly = !finalArgs.length && !supportsSet;

  profile.launch = {
    // A script entry runs the script; an executable entry runs the binary. When
    // the script was followed to a real engine that has a grammar, run the
    // engine directly so the script's own defaults (KLBF Lab's -Setup) are not
    // forced on every launch. The argv always belongs to the program that
    // printed the help page, so exe and argsTemplate move together.
    exe: (profile.guarded || scriptAsEntry) && profile.scriptEntry ? profile.scriptEntry : runScript ? profile.scriptEntry : probeTarget,
    argsTemplate: profile.guarded && profile.wrapperArgs ? profile.wrapperArgs : scriptAsEntry && profile.wrapperArgs ? profile.wrapperArgs : argsTemplate,
    alwaysArgs: [],
    supportsSet,
    guiOnly,
    envKeys: Object.keys(env),
    envParams,
    cacheEnvKeys: cacheKeys,
    seriesArgs,
    notes: buildNotes({ plan, entry, prefix, guiOnly, env, cacheKeys, envParams }),
  };
  profile.env = env;

  // ---- preload ---------------------------------------------------------
  const pre = derivePreload(subGrammars, grammar);
  if (pre) {
    profile.preload = {
      exe: entry,
      argsTemplate: pre.argsTemplate,
      cacheEnvKeys: cacheKeys.length ? cacheKeys : prefix ? [`${prefix}_CACHE_DIR`] : [],
      supportsMode: pre.mode === 'preload',
      supportsJobs: pre.argsTemplate.includes('{jobs}'),
      notes: pre.note,
    };
  }

  profile.commands = [
    ...(grammar.subcommand ? [grammar.subcommand] : []),
    ...grammar.commands.map((c) => c.name),
  ];

  // ---- confidence ------------------------------------------------------
  let score = 0;
  if (hasExeArg) score += 45;
  else if (hasDirArg) score += 35;
  else if (guiOnly && Object.keys(env).length) score += 25;
  if (grammar.ok) score += 20;
  if (prefix) score += 15;
  if (cacheKeys.length) score += 10;
  if (subGrammars.length) score += 10;
  if (plan && RUN_WORDS.test(plan.cmd || '')) score += 10;
  profile.confidence = Math.min(100, score) / 100;
  if (!profile.reason) {
    profile.reason = profile.confidence >= 0.7 ? '信号充分' : '信号不足，建议人工确认';
  }
  return profile;
}

function buildNotes({ plan, entry, prefix, guiOnly, env, cacheKeys, envParams }) {
  const bits = [];
  if (plan?.cmd) bits.push(`子命令 ${plan.cmd}`);
  if (plan?.args?.includes('{gameExe}')) bits.push('主程序走命令行位置参数');
  if (guiOnly) bits.push('没有命令行，只靠环境变量启动');
  if (prefix) bits.push(`环境变量前缀 ${prefix}`);
  if (cacheKeys.length) bits.push(`缓存变量 ${cacheKeys.join('/')}`);
  const knobs = Object.keys(envParams);
  if (knobs.length) bits.push(`画面参数映射 ${knobs.length} 项`);
  return bits.join('；') || `入口 ${entry}`;
}

/* ------------------------------------------------------------------ */
/* merging a profile into an adapter                                   */
/* ------------------------------------------------------------------ */

/**
 * Fill an adapter's gaps with a detected profile. Declared values always win —
 * the profile only supplies what the manifest left empty, so a curated entry
 * never regresses because a probe guessed differently.
 */
/**
 * Is the argv the manifest declares actually understood by this build?
 *
 * The victory forks are the reason this exists: newer builds gained a `play`
 * subcommand, so the manifest templates them all with `play <exe>`. An older
 * clone (cool_fox, PercyScarlett, and the victory.exe bundled inside klbf-lab)
 * still only has `run`, and answers `play` with exit code 2 —
 * "error: unrecognized subcommand 'play'".
 *
 * Returns null when the argv is fine or when we cannot tell (no grammar, or the
 * program takes no subcommand at all), otherwise a short reason.
 */
function validateArgsTemplate(argsTemplate, profile) {
  const args = (argsTemplate || []).filter((a) => typeof a === 'string');
  if (!args.length || !profile) return null;
  const first = args[0];
  if (!/^[a-z][\w-]*$/.test(first)) return null; // starts with a flag or a path
  const known = (profile.commands || []).map((c) => String(c && c.name ? c.name : c).toLowerCase());
  if (!known.length) return null; // no subcommands at all: nothing to contradict
  if (known.includes(first.toLowerCase())) return null;
  return `该版本没有 \`${first}\` 子命令（只有 ${known.slice(0, 6).join('、')}${known.length > 6 ? '…' : ''}）`;
}

function effectiveAdapter(adapter, profile) {
  if (!adapter || !profile || !profile.launch) return adapter;
  const launch = adapter.launch || {};
  const det = profile.launch;
  const declaredArgs = Array.isArray(launch.argsTemplate) ? launch.argsTemplate : [];
  // A verified contract was copied off a machine where this port actually ran
  // (research/verified-launch.json -> adapters.json). It is not a guess, so a
  // probe taken on someone else's PC must not "correct" it back into one. A
  // manual pin still wins: that is the escape hatch for the odd machine where
  // the shipped contract does not fit.
  if (launch.verified && !profile.manual) {
    return {
      ...adapter,
      launch: {
        ...launch,
        detected: { confidence: 1, evidence: ['随包附带的启动契约（已在真机上验证过）'], used: 'verified' },
      },
    };
  }
  // A declared argv wins — unless this build demonstrably does not understand
  // it. Then the probed shape takes over, which is what turns `play` into `run`
  // on the older forks without touching the manifest.
  const invalid = validateArgsTemplate(declaredArgs, profile);
  // A probed entry point that is a wrapper script is authoritative: the script
  // exists precisely because the binary cannot be started on its own
  // (klbf-lab refuses to run outside its launcher, GTA6-BootTest's run.bat adds
  // the stub folder, log folder, timeout and mode that harness.exe demands).
  const detScript = /\.(cmd|bat|ps1)$/i.test(det.exe || profile.entry || '');
  // A hand-pinned profile (profile:override) is the last word: the user looked at
  // this exact machine and said "start it like this". It outranks both the
  // shipped contract and anything the probe guessed.
  const useDeclared = profile.manual ? false : declaredArgs.length && !invalid && !detScript;

  // An argv shape belongs to the program that printed the help page. When the
  // probe followed a wrapper (xvalkyrie.exe -> xvboot.exe, KLBF Lab.cmd ->
  // victory.exe), taking the probed args while keeping the declared exe would
  // hand one program's command line to another.
  const detExe = det.exe || profile.entry || '';
  const declaredExe = launch.exe || '';
  const exeDiffers = Boolean(detExe && declaredExe && detExe.toLowerCase() !== declaredExe.toLowerCase());
  const exe = useDeclared ? declaredExe || detExe : exeDiffers || !declaredExe ? detExe : declaredExe;
  const mergedLaunch = {
    ...launch,
    exe,
    argsTemplate: useDeclared ? declaredArgs : det.argsTemplate,
    alwaysArgs: launch.alwaysArgs?.length ? launch.alwaysArgs : det.alwaysArgs,
    supportsSet: launch.supportsSet !== undefined ? launch.supportsSet : det.supportsSet,
    guiOnly: declaredArgs.length ? Boolean(launch.guiOnly) : Boolean(det.guiOnly),
    cacheEnvKeys: launch.cacheEnvKeys?.length ? launch.cacheEnvKeys : det.cacheEnvKeys,
    envParams: Object.keys(launch.envParams || {}).length ? launch.envParams : det.envParams,
    seriesArgs: launch.seriesArgs?.length ? launch.seriesArgs : det.seriesArgs,
    notes: launch.notes || det.notes,
    detected: {
      confidence: profile.confidence,
      evidence: profile.evidence,
      prefix: profile.prefix,
      used: useDeclared ? 'declared' : 'profile',
      corrected: invalid || '',
    },
  };
  if (invalid && useDeclared === false && det.argsTemplate?.length) {
    mergedLaunch.notes = `${invalid}，已改用探测到的启动方式：${det.argsTemplate.join(' ')}`;
  }
  const env = { ...(profile.env || {}), ...(adapter.env || {}) };
  // Picture knobs arrive one of two ways: as argv switches (VIctory family) or
  // as environment variables (leonida). When the argv already carries them,
  // repeating them as env would be a second, possibly conflicting, source of
  // truth — so the probed envParams only apply to ports that have no such argv.
  const argvCarriesPicture = /\{res|\{dlss|\{framegen|\{fps\}|--res|--dlss|--framegen|--fps/.test(
    JSON.stringify(mergedLaunch.argsTemplate || []),
  );
  if (!Object.keys(launch.envParams || {}).length) {
    mergedLaunch.envParams = argvCarriesPicture ? {} : det.envParams;
  }
  let preload = adapter.preload || null;
  if (!preload && profile.preload) {
    preload = {
      exe: profile.preload.exe,
      argsTemplate: profile.preload.argsTemplate,
      cacheEnvKeys: profile.preload.cacheEnvKeys,
      supportsMode: profile.preload.supportsMode,
      supportsJobs: profile.preload.supportsJobs,
      notes: profile.preload.notes,
      detected: true,
    };
  }
  return { ...adapter, launch: mergedLaunch, env, preload };
}

/* ------------------------------------------------------------------ */
/* persistence                                                         */
/* ------------------------------------------------------------------ */

class ProfileStore {
  constructor(file) {
    this.file = file;
    this.data = { version: PROFILE_VERSION, profiles: {} };
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.profiles) this.data = parsed;
    } catch {
      /* first run */
    }
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
      return true;
    } catch {
      return false;
    }
  }

  get(repo) {
    return this.data.profiles[String(repo || '').toLowerCase()] || null;
  }

  set(repo, profile) {
    this.data.profiles[String(repo || '').toLowerCase()] = profile;
    this.save();
    return profile;
  }

  remove(repo) {
    delete this.data.profiles[String(repo || '').toLowerCase()];
    this.save();
  }

  list() {
    return Object.values(this.data.profiles);
  }

  /** A cached profile is stale when the entry file changed size or vanished. */
  isFresh(repo, portDir) {
    const p = this.get(repo);
    if (!p || !p.entry || !p.portDir) return false;
    // A profile produced by an older detector is not trustworthy: the parser
    // learned new shapes (bare positionals, inline subcommands, script
    // follow-through) and its output would keep a port on a bad argv forever.
    if (Number(p.version) !== PROFILE_VERSION) return false;
    if (path.resolve(p.portDir) !== path.resolve(String(portDir || ''))) return false;
    try {
      const stat = fs.statSync(path.resolve(p.portDir, p.entry));
      return stat.size > 0;
    } catch {
      return false;
    }
  }
}

module.exports = {
  PROFILE_VERSION,
  detectProfile,
  effectiveAdapter,
  parseHelp,
  parseSubHelp,
  scanEnvNames,
  scanFlags,
  pickPrefix,
  deriveLaunchArgs,
  deriveSeriesArgs,
  derivePreload,
  deriveEnvParams,
  rankEntry,
  readHead,
  validateArgsTemplate,
  scriptTakesGameArg,
  ps1GameParam,
  pickWrapper,
  ProfileStore,
};
