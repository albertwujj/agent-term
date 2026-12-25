// A help link opens a page on the list, in the clone, and nothing in the source
// gives a repository's address: the docs do (src/help-pages.js). That the pages
// hold what is asked of them is test/docs.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { componentsStep, helpPage } = require('../src/help-pages');

const root = path.join(__dirname, '..');

test('a page is a path in the clone, with its section', () => {
  assert.deepEqual(helpPage('setupComponents', '/a'), { path: '/a/docs/setup.md', section: 'add-the-local-components' });
  assert.equal(componentsStep('/a'), '"Add the local components" in /a/docs/setup.md');
});

test('only a name on the list is a page', () => {
  for (const name of ['docs/setup.md', '../setup', 'constructor', '__proto__', '', undefined, null, 1]) assert.equal(helpPage(name, root), null, String(name));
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
