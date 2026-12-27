const assert = require('assert');
const { detectCli, parseLaunch, launchOptions, leftOutNote, commandRunsCli } = require('../src/cli-detect');

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  try { fn(); testsPassed++; console.log(`  ✓ ${name}`); }
  catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

console.log('cli-detect');

test('a shell command names the CLI it starts, by its leading word', () => {
  assert.strictEqual(detectCli('claude'), 'claude');
  assert.strictEqual(detectCli('  codex --model gpt-5 '), 'codex');
  assert.strictEqual(detectCli('gh copilot suggest'), 'copilot');
  assert.strictEqual(detectCli('copilot'), 'copilot');
  assert.strictEqual(detectCli('cursor-agent'), 'agent');
  assert.strictEqual(detectCli('agent --resume'), 'agent');
});

test('a command that merely mentions a CLI is not its launch', () => {
  for (const cmd of ['echo codex', 'cd /tmp && codex', 'codex-tools', 'claudee', 'git status', '', null]) {
    assert.strictEqual(detectCli(cmd), null, JSON.stringify(cmd));
  }
});

test('the picker reads a name or a unique prefix as a launch, options carried', () => {
  assert.deepStrictEqual(parseLaunch('cl'), { cli: 'claude', command: 'claude', typed: 'cl', args: '' });
  assert.deepStrictEqual(parseLaunch('Codex'), { cli: 'codex', command: 'codex', typed: 'Codex', args: '' });
  assert.deepStrictEqual(parseLaunch('cl --resume'),
    { cli: 'claude', command: 'claude --resume', typed: 'cl', args: '--resume' });
  assert.deepStrictEqual(parseLaunch('codex  --model gpt-5 -a never '),
    { cli: 'codex', command: 'codex --model gpt-5 -a never', typed: 'codex', args: '--model gpt-5 -a never' });
});

test('an invocation the patterns know in full is a launch as typed', () => {
  assert.deepStrictEqual(parseLaunch('gh copilot'), { cli: 'copilot', command: 'gh copilot', typed: '', args: '' });
  assert.deepStrictEqual(parseLaunch('cursor-agent --x'), { cli: 'agent', command: 'cursor-agent --x', typed: '', args: '' });
});

test('an ambiguous prefix or a shell command is not a launch', () => {
  for (const text of ['c', 'co --model x', 'make test', 'cd ~/repo', 'echo claude', '', '   ']) {
    assert.strictEqual(parseLaunch(text), null, JSON.stringify(text));
  }
});

test('the options a launch line names, which a resume leaves out', () => {
  for (const [line, options] of [
    ['claude', []],
    ['claude "why does --force fail?"', []],
    ['claude --permission-mode default --model=haiku "fix it"', ['--permission-mode', '--model']],
    ["claude --append-system-prompt 'use --dry-run' --allowedTools \"Bash(ls *)\" Read", ['--append-system-prompt', '--allowedTools']],
    ['claude --settings \'{"a":"-x --y"}\' -- --not-one', ['--settings']],
    ['claude -c', []],
    ['claude --resume 9f8e7d6c --permission-mode plan', ['--permission-mode']],
    ['claude --verbose && ls --all --color', ['--verbose']],
    ['codex --no-alt-screen', []],
    ['codex --no-alt-screen resume --last -s read-only -c model=x -c a=b', ['-s', '-c']],
    ['make --jobs 4', []],
    ['', []],
  ]) assert.deepStrictEqual(launchOptions(line), options, line);
});

test('and what is said of them', () => {
  assert.strictEqual(leftOutNote(['--permission-mode', '--model']),
    ' The options it was started with (--permission-mode, --model) are not used again.');
  assert.strictEqual(leftOutNote([]), '');
  assert.strictEqual(leftOutNote(undefined), '');
});

test('the process holding the terminal is the CLI when its command line names it', () => {
  for (const [line, cli] of [
    ['claude', 'claude'],
    ['claude --resume 9f8e7d6c', 'claude'],
    ['node /usr/lib/node_modules/@openai/codex/bin/codex.js --no-alt-screen', 'codex'],
    ['/home/u/.local/share/cursor-agent/versions/1/node index.js', 'agent'],
    ['/bin/sh /tmp/fakes/bin/claude', 'claude'],
    ['gh copilot', 'copilot'],
  ]) assert.strictEqual(commandRunsCli(line, cli), true, line);
  for (const [line, cli] of [
    ['sleep 600', 'claude'],
    ['vim notes.md', 'codex'],
    ['claude', 'codex'],
    ['', 'claude'],
    [null, 'claude'],
    ['claude', null],
  ]) assert.strictEqual(commandRunsCli(line, cli), false, JSON.stringify(line));
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
