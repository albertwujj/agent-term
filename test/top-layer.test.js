// What is drawn on the window is raised over a view that fills it
// (src/top-layer.js): shown as a popover while a view is up, and shown
// again when a view comes up over it. jsdom has no popovers, so the two
// calls and the state they leave are stood in for here; that a raised
// element is really seen over the three columns is
// test/e2e/md-column-terminal.mjs.

const { JSDOM } = require('jsdom');

const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
global.window = dom.window;
global.document = dom.window.document;

const calls = [];
const proto = dom.window.HTMLElement.prototype;
proto.showPopover = function showPopover() {
  if (this.__open) throw new Error('shown twice');
  this.__open = true;
  calls.push(`show:${this.id}`);
};
// A popover on its way out gives the keyboard up.
proto.hidePopover = function hidePopover() {
  this.__open = false;
  calls.push(`hide:${this.id}`);
  if (this.contains(document.activeElement)) document.activeElement.blur();
};
const matches = proto.matches;
proto.matches = function matchesWithPopover(selector) {
  return selector === ':popover-open' ? !!this.__open : matches.call(this, selector);
};

const { raise, raiseAll } = require('../src/top-layer');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail !== undefined ? `  ${JSON.stringify(detail)}` : ''}`); }
}
const add = (id) => {
  const el = document.body.appendChild(document.createElement('div'));
  el.id = id;
  return el;
};
const raised = (el) => el.getAttribute('popover') === 'manual' && el.classList.contains('at-raised') && el.__open === true;

// --- with no view up ---
const toast = add('toast');
check('raise gives the element back', raise(toast) === toast);
check('with no view up it is left as it is', !toast.hasAttribute('popover') && calls.length === 0, calls);

// --- a view comes up over it ---
const view = add('view');
view.className = 'at-fullscreen-surface';
raiseAll();
check('a view that comes up has it over it', raised(toast) && calls.join() === 'show:toast', calls);
check('the defaults a popover is given are taken off in a rule of no weight',
  document.querySelectorAll('#at-top-layer-style').length === 1
  && document.getElementById('at-top-layer-style').textContent.includes(':where([popover].at-raised)'));

// --- raised while a view is up ---
const chooser = add('chooser');
const field = chooser.appendChild(document.createElement('input'));
raise(chooser);
check('what is raised while a view is up is over it at once', raised(chooser) && calls.at(-1) === 'show:chooser', calls);
check('and the rule is not written twice', document.querySelectorAll('#at-top-layer-style').length === 1);

// --- another view comes up: each to the front again, the keyboard kept ---
field.focus();
calls.length = 0;
raiseAll();
check('another view coming up brings each to the front again, in the order they were raised',
  calls.join() === 'hide:toast,show:toast,hide:chooser,show:chooser' && raised(toast) && raised(chooser), calls);
check('and the keyboard stays where it was', document.activeElement === field);

// --- an element that has left the document ---
toast.remove();
calls.length = 0;
raiseAll();
check('one that has left the document is forgotten', calls.join() === 'hide:chooser,show:chooser', calls);
check('and one never in it is not taken up', raise(document.createElement('div')) && calls.length === 2);
check('nothing is asked of nothing', raise(null) === null);

// --- where there are no popovers ---
delete proto.showPopover;
const plain = add('plain');
raise(plain);
check('where there are no popovers the element is left as it is', !plain.hasAttribute('popover') && !plain.classList.contains('at-raised'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
