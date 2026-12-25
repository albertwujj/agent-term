// The clone prompt the terminal sends, finding no agent-threads: the setup
// guide's own step for it. That the guide has that step is test/docs.test.js.

const assert = require('assert');
const { agentThreadsClonePrompt } = require('../src/loop-install');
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

const ROOT = '/home/me/agent-term';
const PROMPT = agentThreadsClonePrompt(ROOT);

console.log('loop-install');

test("the prompt asks for the setup guide's step, into ai/agent-threads", () => {
  const [, repo, dest] = PROMPT.match(/^Clone (\S+) into (\S+) /) || [];
  // The prompt names the clone's own folder: asked for "ai/" alone, an agent
  // makes ai/ the clone, and the runbook lookup under ai/agent-threads misses it.
  assert.strictEqual(dest, `ai/${repo}`, PROMPT);
  assert.ok(PROMPT.includes(`"Add the local components" in ${ROOT}/docs/setup.md`), PROMPT);
});

test('a checkout on a stable pointer asks for agent-threads at the same one', () => {
  for (const pointer of ['stable/mac', 'stable/windows']) {
    const prompt = agentThreadsClonePrompt(ROOT, pointer);
    assert.ok(prompt.startsWith(PROMPT.split(' in this project')[0]), prompt);
    assert.ok(prompt.includes(`on its ${pointer} branch`), prompt);
    assert.ok(prompt.includes('.gitignore') && !/\n/.test(prompt), prompt);
  }
  assert.ok(!/branch/.test(PROMPT), PROMPT);
});

test("the pointer is read from the checkout's .git/HEAD", () => {
  const at = (head) => ({ readFileSync: () => head });
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/stable/windows\n')), 'stable/windows');
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/stable/mac\n')), 'stable/mac');
  assert.strictEqual(checkoutPointer('/x', at('ref: refs/heads/main\n')), null);
  assert.strictEqual(checkoutPointer('/x', at('cf32b531017410e278ace0179ed46758462f95e0\n')), null);
  assert.strictEqual(checkoutPointer('/x', { readFileSync: () => { throw new Error('ENOENT'); } }), null);
});

test('the prompt keeps the folder out of .gitignore', () => {
  assert.ok(PROMPT.includes('leave ai/ out of .gitignore'), PROMPT);
});

test('the prompt is one line, since it is pasted and submitted as one', () => {
  assert.ok(!/\n/.test(PROMPT));
});

console.log(`\n${testsPassed} passed, ${testsFailed} failed`);
process.exit(testsFailed > 0 ? 1 : 0);
