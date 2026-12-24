// How the Chrome panel's three processes talk. Between an AgentTerm window and
// the helper Chrome starts (host.js): one JSON message a line, on a local
// socket. Between the helper and the extension: Chrome's native messaging, a
// 32-bit length and then the JSON.

function line(message) {
  return JSON.stringify(message) + '\n';
}

function lineReader(onMessage) {
  let rest = '';
  return (chunk) => {
    rest += chunk;
    if (!chunk.includes('\n')) return; // a long one, an image say, is looked through once
    let end;
    while ((end = rest.indexOf('\n')) !== -1) {
      const text = rest.slice(0, end);
      rest = rest.slice(end + 1);
      let message;
      try { message = JSON.parse(text); } catch { continue; }
      if (message && typeof message === 'object') onMessage(message);
    }
  };
}

function nativeFrame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

function nativeReader(onMessage) {
  let waiting = Buffer.alloc(0);
  let more = []; // what came of a message that is not all here
  let length = 0;
  return (chunk) => {
    more.push(chunk);
    length += chunk.length;
    if (waiting.length >= 4 && length < 4 + waiting.readUInt32LE(0)) return;
    waiting = Buffer.concat([waiting, ...more]);
    more = [];
    length = waiting.length;
    while (waiting.length >= 4) {
      const size = waiting.readUInt32LE(0);
      if (waiting.length < 4 + size) return;
      const body = waiting.subarray(4, 4 + size).toString('utf8');
      waiting = waiting.subarray(4 + size);
      length = waiting.length;
      let message;
      try { message = JSON.parse(body); } catch { continue; }
      if (message && typeof message === 'object') onMessage(message);
    }
  };
}

// Chrome refuses a message over 1 MB from the helper. A character is six bytes
// at most in JSON (an escape character is six), so this many always fit. A cut
// never parts a surrogate pair, which JSON would carry but a terminal would
// draw as two broken characters.
const PART_CHARS = 100000;
function parts(text, size = PART_CHARS) {
  const out = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(text.length, at + size);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

// One too long for that goes in pieces of its JSON, for the panel to put together
// (piecer). A piece's text has no control characters, so a character of it is
// three bytes at most.
function nativeFrames(message) {
  const text = JSON.stringify(message);
  if (text.length <= PART_CHARS) return [nativeFrame(message)];
  const pieces = parts(text);
  return pieces.map((piece, i) => nativeFrame({ type: 'piece', text: piece, last: i === pieces.length - 1 }));
}
function piecer(onMessage) {
  let text = '';
  return (message) => {
    if (message.type !== 'piece') { onMessage(message); return; }
    text += message.text;
    if (!message.last) return;
    const whole = JSON.parse(text);
    text = '';
    onMessage(whole);
  };
}

const SEEN_FILE = 'extension-seen'; // left by the helper: Chrome has the extension

module.exports = { SEEN_FILE, line, lineReader, nativeFrame, nativeFrames, nativeReader, parts, piecer, PART_CHARS };
