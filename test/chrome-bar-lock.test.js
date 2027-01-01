// node test/chrome-bar-lock.test.js — the chrome bar's markup: the text slot
// by state, and the padlock for each lock state (src/lock-status.js →
// src/chrome-bar.js).
const assert = require('assert');
const bar = require('../src/chrome-bar');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`  ✗ ${name}\n      ${err.message}`); }
}
const count = (s, re) => (s.match(re) || []).length;

test('no lock state, or state none: no icon', () => {
  assert.equal(bar.renderLockMarkup(null), '');
  assert.equal(bar.renderLockMarkup({ state: 'none' }), '');
  assert.equal(bar.renderLockMarkup({ state: 'bogus' }), '');
  assert.ok(!bar.renderBarMarkup({ cli: 'claude', prompt: 'x' }).includes('at-chrome-lock'));
});

test('free: open shackle, outline body, muted grey', () => {
  const m = bar.renderLockMarkup({ state: 'free', tooltip: 'lock/agent free · on work/x' });
  assert.ok(m.includes('class="at-chrome-lock free"'));
  assert.ok(m.includes('color:#909090'));
  assert.ok(m.includes('a3 3 0 0 0-6 0'), 'open shackle');
  assert.equal(count(m, /<rect[^>]*fill="none"/g), 1, 'outline body');
  assert.ok(m.includes('title="lock/agent free · on work/x"'));
});

test('mine: filled body with the check, the working dot green', () => {
  const m = bar.renderLockMarkup({ state: 'mine', tooltip: 'lock/agent · work/a · you' });
  assert.ok(m.includes('class="at-chrome-lock mine"'));
  assert.ok(m.includes('color:#a3d977'));
  assert.ok(m.includes('fill="currentColor"'), 'filled body');
  assert.ok(m.includes('l1.7 1.7 3.3-3.5'), 'check mark');
});

test('other-active: filled body in the holder window\'s hue, no check', () => {
  const m = bar.renderLockMarkup({ state: 'other-active', hue: 330, tooltip: 't' });
  assert.ok(m.includes('color:' + bar.hueColor(330)));
  assert.ok(m.includes('fill="currentColor"'));
  assert.ok(!m.includes('l1.7 1.7 3.3-3.5'), 'no check');
});

test('other-idle: outline body in the holder window\'s hue', () => {
  const m = bar.renderLockMarkup({ state: 'other-idle', hue: 120, tooltip: 't' });
  assert.ok(m.includes('color:' + bar.hueColor(120)));
  assert.equal(count(m, /<rect[^>]*fill="none"/g), 1);
  assert.ok(!m.includes('stroke-dasharray'));
});

test('other-* without a known hue falls back to grey', () => {
  assert.ok(bar.renderLockMarkup({ state: 'other-active', hue: null, tooltip: 't' }).includes('color:#909090'));
});

test('no-window: both shackle and body dashed, grey', () => {
  const m = bar.renderLockMarkup({ state: 'no-window', tooltip: 't' });
  assert.ok(m.includes('color:#7a7a7a'));
  assert.equal(count(m, /stroke-dasharray="1.8 1.3"/g), 2, 'shackle and body both dashed');
});

test('tooltip is escaped', () => {
  const m = bar.renderLockMarkup({ state: 'free', tooltip: 'a "b" <c>' });
  assert.ok(m.includes('title="a &quot;b&quot; &lt;c&gt;"'));
});

test('a prompt that names nothing is in the bar as dim as the line that waits for one', () => {
  const dim = (state) => bar.renderBarMarkup({ cli: 'claude', ...state }).includes('class="at-chrome-text dim"');
  assert.deepEqual([dim({}), dim({ prompt: 'TypeError: x', named: false }), dim({ prompt: 'fix it', named: true })], [true, true, false]);
});

test('renderBarMarkup draws the icon and no working dot', () => {
  const m = bar.renderBarMarkup({ cli: 'claude', prompt: 'fix login', isWorking: true, lock: { state: 'mine', tooltip: 'you' } });
  assert.ok(m.includes('at-chrome-lock mine'));
  assert.ok(!m.includes('at-chrome-dot'));
});

// --- background-jobs indicator ---

test('jobs: nothing running → no icon', () => {
  assert.equal(bar.renderJobsMarkup(null), '');
  assert.equal(bar.renderJobsMarkup({ count: 0, jobs: [] }), '');
  assert.ok(!bar.renderBarMarkup({ cli: 'claude', prompt: 'x' }).includes('at-chrome-jobs'));
});

test('jobs: one running → grey arc, singular tooltip naming the command', () => {
  const m = bar.renderJobsMarkup({ count: 1, jobs: [{ cmd: 'watch-build.sh --url http://j/42/', startedMs: 1 }] });
  assert.ok(m.includes('class="at-chrome-jobs"'));
  assert.ok(m.includes('color:#909090'));
  assert.ok(m.includes('stroke-dasharray'), 'open-arc glyph');
  assert.ok(m.includes('title="background job running:\nwatch-build.sh --url http://j/42/"'));
  assert.ok(!m.includes('at-chrome-jobs-count'), 'no number for one job');
});

test('jobs: more than one running → warn amber, count beside the arc and in the tooltip', () => {
  const m = bar.renderJobsMarkup({ count: 3, jobs: [{ cmd: 'a' }, { cmd: 'b' }, { cmd: 'c' }] });
  assert.ok(m.includes('color:#dcdcaa'));
  assert.ok(m.includes('3 background jobs running:'));
  assert.match(m, /<\/svg><span class="at-chrome-jobs-count">3<\/span><\/span>$/);
});

test('jobs: tooltip is escaped', () => {
  const m = bar.renderJobsMarkup({ count: 1, jobs: [{ cmd: 'echo "<hi>"' }] });
  assert.ok(m.includes('&quot;&lt;hi&gt;&quot;'));
});

test('jobs: bar renders the jobs icon beside the lock', () => {
  const m = bar.renderBarMarkup({
    cli: 'claude', prompt: 'x',
    jobs: { count: 1, jobs: [{ cmd: 'demo' }] },
    lock: { state: 'mine', tooltip: 'you' },
  });
  assert.ok(m.indexOf('at-chrome-jobs') >= 0 && m.indexOf('at-chrome-lock') >= 0);
  assert.ok(m.indexOf('at-chrome-jobs') < m.indexOf('at-chrome-lock'), 'jobs left of lock');
});

// --- held-reports indicator ---

const held = (over = {}) => ({
  count: 1, reason: 'quiet', quietMs: 120_000,
  items: [{ text: 'watch-build.sh: VERDICT=SUCCESS', finishedAt: 1000, gone: false }],
  ...over,
});

test('held: nothing waiting → no icon', () => {
  assert.equal(bar.renderHeldMarkup(null), '');
  assert.equal(bar.renderHeldMarkup({ count: 0, items: [] }), '');
  assert.ok(!bar.renderBarMarkup({ cli: 'claude', prompt: 'x' }).includes('at-chrome-held'));
});

test('held: in the quiet period → grey, saying how long and naming the report', () => {
  const m = bar.renderHeldMarkup(held());
  assert.ok(m.includes('class="at-chrome-held"'));
  assert.ok(m.includes('color:#909090'));
  assert.ok(m.includes('title="job report waiting: it goes out after 2m of quiet\nwatch-build.sh: VERDICT=SUCCESS"'));
  assert.ok(!m.includes('at-chrome-jobs-count'), 'no number for one report');
});

test('held: agent active → grey, saying the agent is why', () => {
  const m = bar.renderHeldMarkup(held({ reason: 'active' }));
  assert.ok(m.includes('color:#909090'));
  assert.ok(m.includes('the agent is active, and it goes out after 2m of quiet'));
});

test('held: composing → amber, the hold only the user ends, naming what ends it', () => {
  const m = bar.renderHeldMarkup(held({ reason: 'composing' }));
  assert.ok(m.includes('color:#dcdcaa'));
  assert.ok(m.includes('keys were typed here since the last Enter, and it waits for the next one'));
});

test('held: several → count beside the envelope and in the tooltip', () => {
  const m = bar.renderHeldMarkup(held({ count: 2, items: [{ text: 'a' }, { text: 'b' }] }));
  assert.ok(m.includes('2 job reports waiting:'));
  assert.match(m, /<\/svg><span class="at-chrome-jobs-count">2<\/span><\/span>$/);
});

test('held: a report with no text still names something, and a short quiet period reads in seconds', () => {
  const m = bar.renderHeldMarkup(held({ quietMs: 3000, items: [{ text: '' }] }));
  assert.ok(m.includes('after 3s of quiet\nbackground job'));
});

test('held: tooltip is escaped', () => {
  const m = bar.renderHeldMarkup(held({ items: [{ text: 'echo "<hi>"' }] }));
  assert.ok(m.includes('&quot;&lt;hi&gt;&quot;'));
});

test('held: bar draws it between the jobs icon and the lock', () => {
  const m = bar.renderBarMarkup({
    cli: 'claude', prompt: 'x', heldReports: held(),
    jobs: { count: 1, jobs: [{ cmd: 'demo' }] },
    lock: { state: 'mine', tooltip: 'you' },
  });
  assert.ok(m.indexOf('at-chrome-jobs') < m.indexOf('at-chrome-held'), 'right of the jobs icon');
  assert.ok(m.indexOf('at-chrome-held') < m.indexOf('at-chrome-lock'), 'left of the lock');
});

test('held popover: one row per report, why it waits, and the send button', () => {
  const m = bar.renderHeldPopoverMarkup(held({
    count: 2, reason: 'composing',
    items: [
      { text: 'a <b>', finishedAt: 1000, gone: false },
      { text: 'c', finishedAt: 1000, gone: true },
    ],
  }), 1000 + 180_000);
  assert.ok(m.includes('a &lt;b&gt;'), 'escaped');
  assert.ok(m.includes('finished 3m ago'));
  assert.ok(m.includes('gone 3m ago'));
  assert.ok(m.includes('keys were typed here since the last Enter'));
  assert.ok(m.includes('class="at-chrome-held-send">To prompt<'), 'the user\'s Enter sends it');
});

test('held popover: with no keys typed, the button sends', () => {
  for (const reason of ['quiet', 'active']) {
    const m = bar.renderHeldPopoverMarkup(held({ reason }), 2000);
    assert.ok(m.includes('class="at-chrome-held-send">Send now<'), reason);
  }
});

test('text slot: the start line before any CLI, then waiting, then the prompt', () => {
  const before = bar.renderBarMarkup({});
  assert.ok(before.includes(bar.START_LINE), 'start line');
  assert.ok(before.includes('at-chrome-sessions'), 'click target for the picker');
  assert.ok(before.includes(' dim'), 'dim');
  const waiting = bar.renderBarMarkup({ cli: 'claude' });
  assert.ok(waiting.includes('waiting for prompt…') && !waiting.includes('at-chrome-sessions'));
  const prompt = bar.renderBarMarkup({ cli: 'claude', prompt: 'fix <login>' });
  assert.ok(prompt.includes('fix &lt;login&gt;') && !prompt.includes(' dim'));
});

test('grip: a drag handle between the text and the icons, in every state', () => {
  for (const state of [{}, { cli: 'claude' }, { cli: 'claude', prompt: 'x', lock: { state: 'mine' } }]) {
    const m = bar.renderBarMarkup(state);
    const grip = m.indexOf('at-chrome-grip');
    assert.ok(grip > m.indexOf('at-chrome-text'), 'grip after the text');
    if (state.lock) assert.ok(grip < m.indexOf('at-chrome-lock'), 'grip before the icons');
  }
  assert.match(bar.BAR_CSS, /\.at-chrome-grip \{[^}]*flex: 1 0 \d+px;[^}]*-webkit-app-region: drag;/);
  assert.match(bar.BAR_CSS, /\.at-chrome-text \{[^}]*flex: 0 1 auto;/);
});

console.log(`\nchrome-bar lock: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
