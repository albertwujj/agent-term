// The app's own pages (src/help-pages.js) as a test finds them open. What they
// say is theirs, and differs where a copy of the repository has docs of its
// own: a test reads the words it looks for off the page in the clone.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { CHECKOUT_DIR } from './electron.mjs';

const require = createRequire(import.meta.url);
const { helpPage } = require('../../src/help-pages');
const { findHeadingByFragment, renderMarkdownDocument } = require('../../src/markdown-render');

// The heading a help link lands on: its section's, or else the page's first.
export function helpHeading(name) {
  const page = helpPage(name, CHECKOUT_DIR);
  const { headings } = renderMarkdownDocument(fs.readFileSync(page.path, 'utf8'));
  const { level, title } = page.section ? findHeadingByFragment(headings, page.section) : headings[0];
  return { level, title: title.replace(/`/g, '') };
}

// Whether it is on the screen, on either page of the two: a short document can
// have a section near its end on the second, or low on the first.
export function helpPageShown(page, name) {
  return page.evaluate(({ level, title }) => [...document.querySelectorAll(`.vb-shell.vb-md.open .md-viewer-body h${level}`)].some((heading) => {
    if (heading.textContent.trim() !== title) return false;
    const box = heading.getBoundingClientRect();
    const there = box.height > 0 && document.elementFromPoint(box.left + 4, box.top + box.height / 2);
    return !!there && heading.contains(there);
  }), helpHeading(name));
}
