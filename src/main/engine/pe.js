'use strict';
/**
 * Minimal PE header reading.
 *
 * The launcher has to know one thing about a Windows executable before it runs
 * it: is it a console program or a windowed one? A console program answers
 * `--help` in milliseconds and prints to the pipe. A windowed program ignores
 * the pipe, opens a window, and sits there until it is killed - which is why
 * probing every candidate blindly used to leave a trail of stray launcher
 * windows behind.
 *
 * The subsystem field lives in the optional header, whose offset depends on the
 * optional header magic (PE32 vs PE32+), so both layouts are handled here.
 */
const fs = require('fs');

const SUBSYSTEM_NAMES = {
  1: 'native',
  2: 'gui',
  3: 'console',
};

const cache = new Map();

/**
 * Read the PE subsystem of a file.
 * @returns {'gui'|'console'|'native'|'unknown'}
 */
function readSubsystem(abs) {
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return 'unknown';
  }
  if (!stat.isFile()) return 'unknown';
  const key = `${abs}:${stat.size}:${stat.mtimeMs}`;
  const hit = cache.get(key);
  if (hit) return hit;

  let result = 'unknown';
  let fd;
  try {
    fd = fs.openSync(abs, 'r');
    const head = Buffer.alloc(0x400);
    const read = fs.readSync(fd, head, 0, head.length, 0);
    if (read >= 0x40 && head.toString('latin1', 0, 2) === 'MZ') {
      const peOffset = head.readUInt32LE(0x3c);
      if (peOffset > 0 && peOffset + 0x60 < read) {
        if (head.toString('latin1', peOffset, peOffset + 4) === 'PE\0\0') {
          const optional = peOffset + 24;
          const magic = head.readUInt16LE(optional);
          // PE32+ (0x20b) keeps the subsystem at 0x44, PE32 (0x10b) at 0x48.
          const subsystemOffset = magic === 0x20b ? optional + 0x44 : optional + 0x48;
          if (subsystemOffset + 2 <= read) {
            const value = head.readUInt16LE(subsystemOffset);
            result = SUBSYSTEM_NAMES[value] || 'unknown';
          }
        }
      }
    }
  } catch {
    result = 'unknown';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
  cache.set(key, result);
  if (cache.size > 400) cache.clear();
  return result;
}

/** True when the file is a windowed program (it will not answer on a pipe). */
function isGuiExecutable(abs) {
  return readSubsystem(abs) === 'gui';
}

module.exports = { readSubsystem, isGuiExecutable };
