// A Claude Code for the tests: it holds the terminal, shows Claude's title and an
// empty prompt, and writes the record of its session that Claude does, with the status a test says.
// Launch the app with `env`, and run `command` in its shell.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function standInClaude(status = 'idle') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-term-claude-e2e-')));
  const sessions = path.join(dir, 'config', 'sessions');
  const command = path.join(dir, 'claude');
  let now = status;
  fs.mkdirSync(sessions, { recursive: true });
  const write = () => fs.writeFileSync(command, `#!/bin/sh
printf '{"pid":%s,"sessionId":"9f8e7d6c-5b4a-4321-8fed-cba987654321","cwd":"%s","kind":"interactive","status":"${now}"}\\n' $$ "$PWD" > '${sessions}/'$$.json
printf '\\033]0;Claude Code\\007❯ '
while read -r line; do :; done
`, { mode: 0o755 });
  write();
  return {
    env: { CLAUDE_CONFIG_DIR: path.join(dir, 'config') },
    command,
    running: () => fs.readdirSync(sessions).length > 0,
    // From now on, and of those that run.
    is(next) {
      now = next;
      write();
      for (const name of fs.readdirSync(sessions)) {
        const file = path.join(sessions, name);
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), status: next }));
      }
    },
    remove() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
