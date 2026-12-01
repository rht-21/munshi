// Talks to the Munshi app running on this computer (http://127.0.0.1:8765 by default).
// Recordings stream there while the meeting runs; nothing goes to any cloud service.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_REQUEST = 16 * 1024 * 1024;

export async function munshiFetch(base, path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('X-Munshi', '1');
  return fetch(`${base}${path}`, { ...init, headers });
}

/** Throws a friendly error if Munshi isn't running. */
export async function ping(base) {
  let res;
  try {
    res = await munshiFetch(base, '/api/ping');
  } catch {
    throw new Error('Munshi isn\'t running. In a terminal, run:  bash run.sh listen');
  }
  if (!res.ok) throw new Error(`Munshi answered with an error (${res.status}).`);
  return res.json();
}

export async function createRecording(base, { title, url }) {
  const res = await munshiFetch(base, '/api/recordings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, url }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Munshi refused the recording (${res.status}).`);
  return data.id;
}

/**
 * Streams a growing recording to Munshi. Data stays in memory until Munshi confirms it,
 * so a short hiccup (or restarting Munshi) loses nothing.
 */
export class MunshiUploader {
  constructor({ base, id, onProgress, fetchImpl, retryDelaysMs }) {
    this.base = base;
    this.id = id;
    this.onProgress = onProgress || (() => {});
    this.retryDelaysMs = retryDelaysMs || [500, 1000, 2000, 5000, 10000, 10000, 20000, 30000, 30000, 60000];
    if (fetchImpl) this._fetch = fetchImpl;
    this.parts = [];
    this.offset = 0; // bytes Munshi has confirmed
    this.busy = null;
    this.finished = false;
    this.lastError = null;
  }

  _fetch(path, init) {
    return munshiFetch(this.base, path, init);
  }

  push(blob) {
    if (this.finished) throw new Error('Uploader already finished');
    if (!blob || !blob.size) return;
    this.parts.push(blob);
    if (!this.busy) {
      this.busy = this._drain(false)
        .catch((e) => { this.lastError = e; })
        .finally(() => { this.busy = null; });
    }
  }

  async finish() {
    this.finished = true;
    while (this.busy) await this.busy;
    await this._drain(true);
    const res = await this._retry(() => this._fetch(`/api/recordings/${this.id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: this.offset }),
    }));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Munshi couldn't finish the recording (${res.status}).`);
    return data;
  }

  async _drain(mustEmpty) {
    let failures = 0;
    while (this.parts.length) {
      const taken = this.parts.length;
      const all = new Blob(this.parts.slice(0, taken));
      const body = all.slice(0, MAX_REQUEST);
      let res;
      try {
        res = await this._fetch(`/api/recordings/${this.id}/data`, {
          method: 'POST',
          headers: { 'X-Offset': String(this.offset), 'Content-Type': 'application/octet-stream' },
          body,
        });
        if (res.status >= 500) throw new Error(`Munshi returned ${res.status}`);
      } catch (e) {
        if (!mustEmpty && failures >= this.retryDelaysMs.length) failures = this.retryDelaysMs.length - 1; // keep trying while recording
        if (mustEmpty && failures >= this.retryDelaysMs.length) throw new Error('Couldn\'t reach Munshi. Is it still running?');
        await sleep(this.retryDelaysMs[failures++]);
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status !== 200 && res.status !== 409) throw new Error(data.error || `Munshi refused the data (${res.status}).`);
      const confirmed = Number(data.size);
      const advanced = confirmed - this.offset;
      if (!(advanced >= 0) || advanced > all.size) throw new Error('Munshi and the extension disagree about the recording size.');
      const rest = all.slice(advanced);
      this.parts = rest.size ? [rest, ...this.parts.slice(taken)] : this.parts.slice(taken);
      this.offset = confirmed;
      if (advanced > 0) failures = 0;
      this.onProgress({ uploaded: this.offset });
    }
  }

  async _retry(fn) {
    let last;
    for (let i = 0; i <= this.retryDelaysMs.length; i++) {
      try {
        const res = await fn();
        if (res.status < 500) return res;
        last = new Error(`Munshi returned ${res.status}`);
      } catch (e) { last = e; }
      if (i < this.retryDelaysMs.length) await sleep(this.retryDelaysMs[i]);
    }
    throw last;
  }
}
