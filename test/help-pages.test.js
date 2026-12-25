// The app's own pages are in the checkout, with the sections their links name,
// and nothing in the source gives a repository's address: the docs do
// (src/help-pages.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { HELP_PAGES, componentsStep, helpPage } = require('../src/help-pages');
const { findHeadingByFragment, renderMarkdownDocument } = require('../src/markdown-render');

const root = path.join(__dirname, '..');

test('each page is there, with its section', () => {
  for (const name of Object.keys(HELP_PAGES)) {
    const page = helpPage(name, root);
    const { headings } = renderMarkdownDocument(fs.readFileSync(page.path, 'utf8'));
    if (page.section) assert.ok(findHeadingByFragment(headings, page.section), `${name}: ${page.section}`);
  }
  assert.deepEqual(helpPage('setupComponents', '/a'), { path: '/a/docs/setup.md', section: 'add-the-local-components' });
});

test('only a name on the list is a page', () => {
  for (const name of ['docs/setup.md', '../setup', 'constructor', '__proto__', '', undefined, null, 1]) assert.equal(helpPage(name, root), null, String(name));
});

test('the step that prompts send an agent to has the address of each component', () => {
  const [, step, file] = componentsStep(root).match(/^"(.+)" in (.+)$/);
  const text = fs.readFileSync(file, 'utf8');
  const at = text.indexOf(`### ${step}\n`);
  assert.ok(at > 0, step);
  const lines = text.slice(at, text.indexOf('\n### ', at + 1));
  for (const repo of ['agent-threads', 'voice-to-agent']) assert.match(lines, new RegExp(`git clone .*\\S+/${repo} ai/${repo}`));
});

test('no source gives the address of a repository', () => {
  const found = [];
  for (const dir of ['src', 'scripts']) {
    for (const name of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      if (!/\.(c?js|mjs|json|html|css|py|sh|ps1|cmd)$/.test(name)) continue;
      fs.readFileSync(path.join(root, dir, name), 'utf8').split('\n').forEach((line, i) => {
        if (/github(?:usercontent)?\.com[/:]/i.test(line) && !/^\s*(?:\/\/|\*|#)/.test(line)) found.push(`${dir}/${name}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(found, []);
});
