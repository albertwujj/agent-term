// Per-agent-term-process stream orchestrator.
//
// Owns the runId. Forwards what the renderer reads of the terminal
// (renderer-watch.js) to the client. Register-on-first-prompt; meta carries the
// session's identity (cli, host, title=its name, hue). No markers, no blocks:
// the viewer places rows by their number. Prompts are local agent-term state
// (window title, icon letters) and aren't streamed.

const os = require('os');
const { genRunId, nowMs } = require('./protocol');

class StreamState {
  constructor({ client, getCli, getIsWorking, getHue } = {}) {
    this.client = client;
    this.getCli = getCli || (() => null);
    this.getIsWorking = getIsWorking || (() => false);
    this.getHue = getHue || (() => null);
    this.runId = genRunId();
    this.registered = false;
    this.host = os.hostname() || 'unknown';
    this.startedAt = nowMs();
    // Last RunMeta we sent. Exposed via getRegistration() so the client
    // can re-register transparently if the hub forgets us.
    this.lastMeta = null;
  }

  getRegistration() {
    return this.lastMeta;
  }

  // The session's name (session-identity.js), at each prompt. The first one
  // registers the run; a later one is told to the hub where it changed. A
  // paste can stand in for the name, and the hub takes no more than 16 KB.
  setTitle(name) {
    const text = String(name || '').slice(0, 1000);
    if (!text) return;
    if (this.registered) {
      if (text === this.lastMeta.title) return;
      this.lastMeta = { ...this.lastMeta, title: text };
      this.client.updateMeta(this.lastMeta);
      return;
    }
    const cli = this.getCli() || 'unknown';
    const hue = this.getHue();
    this.registered = true;
    this.lastMeta = {
      runId: this.runId,
      cli,
      title: text,
      host: this.host,
      startedAt: this.startedAt,
      ...(typeof hue === 'number' ? { hue } : {}),
    };
    this.client.registerRun(this.lastMeta);
  }

  // What is new on the terminal since the last one.
  onBufferUpdate({ gen, oldest, first, base, rows, cols, alt }) {
    if (!this.registered) return;
    this.client.pushSnapshot({
      runId: this.runId,
      gen,
      oldest,
      first,
      base,
      cols,
      rows,
      ...(alt ? { alt } : {}),
      isWorking: !!this.getIsWorking(),
    });
  }

  // A full-screen program came or went: what was printed before it, and its
  // screen, or the terminal's again.
  onBufferFlip({ pushes }) {
    for (const push of pushes) this.onBufferUpdate(push);
  }

  // Rows the hub asked for.
  onRows({ gen, first, end, rows }) {
    if (!this.registered) return;
    this.client.pushRows({ gen, first, end, rows });
  }
}

module.exports = { StreamState };
