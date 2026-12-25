// In the web page beside the panel, put there by it (theme.js): says whether the
// page is dark, and says it again when that changes.
//
// It is read off what the page shows, the ground under points all over the
// window. What a page declares does not tell: Gerrit's declares the same in
// either of its themes. A page with a dark part keeps its answer as it scrolls,
// since it takes more than half to turn it over.

import { treeIn } from './page-text';

const ACROSS = 7; // points, and as many down
const DARK = 0.18; // of the light of white: the grey that is half way to the eye
const SETTLED_MS = 1500;
const LATE_MS = [150, 700]; // after a change that may be of the theme, which can fade in
const LOADED_MS = [0, 2500];

const paper = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
const lights = new Map(); // by colour: a page has few
function lightOf(color) {
  if (!lights.has(color)) lights.set(color, lightIn(color));
  return lights.get(color);
}
function lightIn(color) {
  paper.clearRect(0, 0, 1, 1);
  paper.fillStyle = color;
  paper.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = paper.getImageData(0, 0, 1, 1).data;
  if (alpha < 200) return null; // what is under it shows
  const linear = (value) => (value <= 10 ? value / 3295 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}
function lightAt(x, y, root = document) {
  for (const element of root.elementsFromPoint(x, y)) {
    if (element.getRootNode() !== root) continue;
    const tree = treeIn(element);
    const light = (tree && lightAt(x, y, tree)) ?? lightOf(getComputedStyle(element).backgroundColor);
    if (light !== null) return light;
  }
  return null;
}
// What is behind a page that gives itself no ground goes by its color-scheme.
function lightBehind() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position: fixed; width: 0; height: 0; background: Canvas;';
  document.documentElement.append(probe);
  const light = lightOf(getComputedStyle(probe).backgroundColor);
  probe.remove();
  return light ?? 1;
}

let port = null; // to the panel
let dark = null; // as told
let timers = [];

// How long until the page has a say: one that has only just loaded may show a
// white ground while it builds the dark one, as Gerrit does.
function untilSettled() {
  const [{ domContentLoadedEventEnd } = {}] = performance.getEntriesByType('navigation');
  return domContentLoadedEventEnd ? Math.max(0, domContentLoadedEventEnd + SETTLED_MS - performance.now()) : Infinity;
}
function read() {
  if (!port || !document.body) return;
  const found = [];
  const below = lightOf(getComputedStyle(document.body).backgroundColor); // a short page's body colours the whole window
  for (let i = 1; i <= ACROSS; i += 1) {
    for (let j = 1; j <= ACROSS; j += 1) found.push(lightAt(innerWidth * i / (ACROSS + 1), innerHeight * j / (ACROSS + 1)) ?? below);
  }
  const behind = found.includes(null) ? lightBehind() : 1;
  const share = found.filter((light) => (light ?? behind) < DARK).length / found.length;
  const now = share > (dark === null ? 0.5 : dark ? 0.35 : 0.65);
  if (now === dark) return;
  dark = now;
  port.postMessage({ dark });
}
function readAfter(waits) {
  timers.forEach(clearTimeout);
  const least = untilSettled();
  timers = least === Infinity ? [] : waits.map((ms) => setTimeout(read, least + ms));
}
const changed = () => { if (dark !== null) readAfter(LATE_MS); }; // or the first answer is still to come
// A page's own switch of themes sets a class or an attribute there, as a rule.
const attributes = new MutationObserver(changed);
function loaded() {
  for (const element of [document.documentElement, document.body]) if (element) attributes.observe(element, { attributes: true });
  readAfter(LOADED_MS);
}
const loadedSoon = () => setTimeout(() => { if (port) loaded(); }); // its time is known once the event is over
const system = matchMedia('(prefers-color-scheme: dark)');

function stop() {
  port = null;
  timers.forEach(clearTimeout);
  attributes.disconnect();
  system.removeEventListener('change', changed);
  removeEventListener('DOMContentLoaded', loadedSoon, true);
}
function start(to) {
  if (to.name !== 'agent-term-ground') return;
  if (port) stop();
  port = to;
  dark = null;
  to.onDisconnect.addListener(() => { if (port === to) stop(); });
  system.addEventListener('change', changed);
  addEventListener('DOMContentLoaded', loadedSoon, true);
  loaded();
}

if (globalThis.agentTermGround) globalThis.agentTermGround(); // the one put here before this ends
chrome.runtime.onConnect.addListener(start);
globalThis.agentTermGround = () => {
  chrome.runtime.onConnect.removeListener(start);
  if (port) stop();
};
