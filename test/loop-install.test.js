// The clone prompt the terminal sends asks for the setup guide's own step.
//
// docs/setup.md's recommended setup clones each local component into its own
// folder under ai/ and keeps ai/ out of .gitignore; the terminal, finding no
// agent-threads, asks the agent to do that step for agent-threads. If the two
// drift, the terminal asks the agent for something the docs never described.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { AGENT_THREADS_CLONE_PROMPT, agentThreadsClonePrompt } = require('../src/loop-install');
const { checkoutPointer } = require('../src/checkout-pointer');

let testsPassed = 0, testsFailed = 0;

function test(name, fn) {
  try {
    fn();
    testsPassed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    testsFailed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

const norm = (s) => s.replace(/\s+/g, ' ').trim();

console.log('loop-install');

test("the prompt asks for the setup guide's step: the same clone, into ai/agent-threads, out of .gitignore", () => {
  const setup = fs.readFileSync(path.join(__dirname, '..', 'docs', 'setup.md'), 'utf8');
  const at = setup.indexOf('### Add the local components');
  assert.ok(at !== -1, 'docs/setup.md no longer has its "Add the local components" step');
  const step = norm(setup.slice(at, setup.indexOf('\n### ', at + 1)));
  const [, url, dest] = AGENT_THREADS_CLONE_PROMPT.match(/^Clone (\S+) into (\S+) /) || [];
  assert.ok(url, AGENT_THREADS_CLONE_PROMPT);
  // The prompt names the clone's own folder: asked for "ai/" alone, an agent
  // makes ai/ the clone, and the runbook lookup under ai/agent-threads misses it.
  assert.strictEqual(dest, `ai/${url.split('/').pop()}`, AGENT_THREADS_CLONE_PROMPT);
  assert.ok(step.includes(`git clone -b stable/mac ${url} ${dest}`),
    'the setup step no longer clones agent-threads where the prompt asks, at the stable pointer');
  assert.ok(step.includes('`stable/windows`'), 'the setup step no longer names the Windows pointer');
  assert.ok(/out of `\.gitignore`/.test(step), 'the setup step no longer keeps ai/ out of .gitignore');
});

test('a checkout on a stable pointer asks for agent-threads at the same one', () => {
  for (const pointer of ['stable/mac', 'stable/windows']) {
    const prompt = agentThreadsClonePrompt(pointer);
    assert.ok(prompt.startsWith(AGENT_THREADS_CLONE_PROMPT.split(' in this project')[0]), prompt);
    assert.ok(prompt.includes(`on its ${pointer} branch`), prompt);
    assert.ok(prompt.includes('.gitignore') && !/\n/.test(prompt), prompt);
  }
  assert.strictEqual(agentThreadsClonePrompt(null), AGENT_THREADS_CLONE_PROMPT);
});

test("the pointer is read from the checkout's .git/HEAD", () => {
  const at = (head) => ({ readFileSync: () => head });
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/stable/windows\n')), 'stable/windows');
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/stable/mac\n')), 'stable/mac');
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/main\n')), null);
  assert.strictEqual(checkoutPointer('/x', at('cf32b531017410e278ace0179ed46758462f95e0\n')), null);
  assert.strictEqual(checkoutPointer('/x', { readFileSync: () => { throw new Error('ENOENT'); } }), null);
});

test('the prompt names the repo, the folder, and the .gitignore rule', () => {
  assert.ok(AGENT_THREADS_CLONE_PROMPT.includes('https://github.com/albertwujj/agent-threads'));
  assert.ok(AGENT_THREADS_CLONE_PROMPT.includes('into ai/agent-threads '));
  assert.ok(AGENT_THREADS_CLONE_PROMPT.includes('.gitignore'));
});

test('the prompt is one line, since it is pasted and submitted as one', () => {
  assert.ok(!/\n/.test(AGENT_THREADS_CLONE_PROMPT));
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
