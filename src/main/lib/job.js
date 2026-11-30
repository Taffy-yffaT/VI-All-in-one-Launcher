'use strict';
/**
 * Job context: every long operation (deploy / precompile / launch) runs as a
 * job so the renderer can stream progress, log lines and a cancel button.
 */
const { EventEmitter } = require('events');

let counter = 0;

class Job extends EventEmitter {
  constructor(kind, label, meta = {}) {
    super();
    counter += 1;
    this.id = `${kind}-${Date.now().toString(36)}-${counter}`;
    this.kind = kind;
    this.label = label;
    this.meta = meta;
    this.state = 'running';
    this.startedAt = Date.now();
    this.endedAt = 0;
    this.progress = { percent: 0, phase: '', detail: '' };
    this.logs = [];
    this.children = new Set();
    this.cancelled = false;
    this.result = null;
    this.error = null;
  }

  log(line, level = 'info') {
    const text = String(line).replace(/\r/g, '');
    for (const part of text.split('\n')) {
      if (!part.trim()) continue;
      const entry = { at: Date.now(), level, text: part };
      this.logs.push(entry);
      if (this.logs.length > 4000) this.logs.splice(0, this.logs.length - 4000);
      this.emit('log', entry);
    }
  }

  setProgress(percent, phase, detail = '') {
    this.progress = {
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      phase: phase || this.progress.phase,
      detail,
    };
    this.emit('progress', this.progress);
  }

  attach(child) {
    this.children.add(child);
    child.on('close', () => this.children.delete(child));
    if (this.cancelled) this.kill(child);
  }

  kill(child) {
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    if (process.platform === 'win32' && child.pid) {
      try {
        require('child_process').execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], () => {});
      } catch {
        /* ignore */
      }
    }
  }

  cancel() {
    if (this.state !== 'running') return;
    this.cancelled = true;
    this.log('已请求取消…', 'warn');
    for (const child of Array.from(this.children)) this.kill(child);
    this.finish('cancelled');
  }

  finish(state = 'done', result = null, error = null) {
    if (this.state !== 'running') return;
    this.state = state;
    this.result = result;
    this.error = error ? String(error.message || error) : null;
    this.endedAt = Date.now();
    if (state === 'done') this.setProgress(100, '完成');
    this.emit('end', this.snapshot());
  }

  snapshot() {
    return {
      id: this.id,
      kind: this.kind,
      label: this.label,
      meta: this.meta,
      state: this.state,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      progress: this.progress,
      result: this.result,
      error: this.error,
      logs: this.logs.slice(-400),
    };
  }
}

class JobManager {
  constructor() {
    this.jobs = new Map();
    this.bus = new EventEmitter();
  }

  create(kind, label, meta) {
    const job = new Job(kind, label, meta);
    this.jobs.set(job.id, job);
    this.bus.emit('job:start', job.snapshot());
    job.on('log', (entry) => this.bus.emit('job:log', { id: job.id, entry }));
    job.on('progress', (progress) => this.bus.emit('job:progress', { id: job.id, progress }));
    job.on('end', (snap) => {
      this.bus.emit('job:end', snap);
      // keep finished jobs around briefly for late subscribers
      setTimeout(() => this.jobs.delete(job.id), 10 * 60000).unref?.();
    });
    return job;
  }

  get(id) {
    return this.jobs.get(id) || null;
  }

  active() {
    return Array.from(this.jobs.values())
      .filter((j) => j.state === 'running')
      .map((j) => j.snapshot());
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancel();
    return true;
  }

  cancelAll() {
    for (const job of this.jobs.values()) if (job.state === 'running') job.cancel();
  }
}

module.exports = { Job, JobManager };
