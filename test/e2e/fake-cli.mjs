// An AI CLI for the tests: the Node script `file`, first on PATH as `claude`. AgentTerm
// knows a CLI by the line that starts it and by its process, and its panel in Chrome
// shows only a window with one running. Returns what to type at the shell.
import fs from 'node:fs';
import path from 'node:path';

export function asClaude(dir, file, args = '') {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\nrequire(${JSON.stringify(file)});\n`, { mode: 0o755 });
  return `PATH='${bin}':"$PATH"; unalias claude 2>/dev/null\nclaude ${args}\n`;
}
