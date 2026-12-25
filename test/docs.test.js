// What the app relies on in this repository's own docs, and all that is asked
// of them: a copy of the repository hosted elsewhere has its own docs, with its
// own addresses, and nothing else of its own. So every check that reads the
// docs is here and in no other test, and such a copy, once its other files are
// seen to be the same, has only this to run (npm run test:docs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { HELP_PAGES, componentsStep, helpPage } = require('../src/help-pages');
const { agentThreadsClonePrompt } = require('../src/loop-install');
const { findHeadingByFragment, renderMarkdownDocument } = require('../src/markdown-render');
const { REVIEW_PYTHON_PACKAGE } = require('../src/review-python-dep');

const root = path.join(__dirname, '..');

// The text under a page's heading, down to the next heading as high.
function section(name) {
  const page = helpPage(name, root);
  const text = fs.readFileSync(page.path, 'utf8');
  const { headings } = renderMarkdownDocument(text);
  const heading = findHeadingByFragment(headings, page.section);
  assert.ok(heading, `${HELP_PAGES[name].file} has no section "${page.section}"`);
  const next = headings.find((one) => one.startLine > heading.startLine && one.level <= heading.level);
  return { title: heading.title, text: text.split('\n').slice(heading.startLine, next ? next.startLine - 1 : undefined).join('\n') };
}

test('each page a link opens is there, with the section it opens at', () => {
  for (const name of Object.keys(HELP_PAGES)) {
    const page = helpPage(name, root);
    assert.ok(fs.existsSync(page.path), HELP_PAGES[name].file);
    if (page.section) section(name);
  }
});

test('the step a prompt sends the agent to has what it is sent there for', () => {
  const step = section('setupComponents');
  assert.ok(componentsStep(root).startsWith(`"${step.title}" in `), `the prompt names the step by its heading, "${step.title}"`);
  // A component's address, whichever it is, cloned into the folder the app
  // looks for it in.
  const cloned = (folder) => new RegExp(`git clone\\b.*\\S[/:]\\S*\\s+["']?${folder}(?![\\w-])`).test(step.text);
  const [, threads] = agentThreadsClonePrompt(root).match(/ into (\S+) /);
  assert.ok(cloned(threads), `the clone into ${threads}`);
  // The prompt for dictated words sends the agent here too, and a page silent
  // on it leaves the agent with nothing. A copy that does not offer it says so.
  assert.ok(cloned('ai/voice-to-agent') || /voice-to-agent\s+is\s+not\s+available/i.test(step.text),
    'the clone into ai/voice-to-agent, or the words "voice-to-agent is not available"');
  assert.match(step.text, /\.gitignore/, 'and that the folder stays out of .gitignore');
  // Where the page speaks of the stable pointers it has to name both.
  if (/\bstable\//.test(step.text)) for (const pointer of ['stable/mac', 'stable/windows']) assert.ok(step.text.includes(pointer), pointer);
});

test('the step for reviews names the package their prompt asks for', () => {
  assert.ok(section('setupTerminal').text.includes(REVIEW_PYTHON_PACKAGE), REVIEW_PYTHON_PACKAGE);
});
