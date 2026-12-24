// Notice strip — a short heads-up in the resume band's visual language: a
// dark surface, an accent bar at the left, the UI's sans type, and a ✕ at
// the right of the same line. Amber, where the band's blue is guidance: it
// explains what happened rather than asking for a step. Two uses:
//
//   noticeElement(message, { action })
//                            a note row the resume band hangs under itself
//                            (resume-hint.js), so it arrives and leaves with
//                            the band
//   showNotice(message, { top })
//                            a standalone strip across the window, for a
//                            notice with no band to belong to
//
// The ✕ removes the notice alone, then calls `onClose`, for a notice whose
// owner has something running on its behalf. An `action` ({ label, onClick,
// title }) is the one step the notice offers, as a button before the ✕;
// onClick gets the button. A `link` ({ label, onClick }) follows the text,
// for where to read more.

const NOTICE_CSS = `
.at-notice {
  --at-notice-accent: #d7ba7d;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 12px 6px 20px;
  box-sizing: border-box;
  background: color-mix(in srgb, var(--at-notice-accent) 13%, #0c0c0c);
  border-bottom: 1px solid color-mix(in srgb, var(--at-notice-accent) 30%, #0c0c0c);
  box-shadow: inset 4px 0 0 var(--at-notice-accent);
  font: 14px/20px "Segoe UI", "Segoe UI Variable", system-ui, sans-serif;
  color: #ddd5c3;
  user-select: none;
}
.at-notice-standalone {
  position: fixed;
  left: 0;
  right: 0;
  z-index: 8950;   /* over the bands that share the top (8900), under the chrome bar (9000) */
  animation: at-notice-in 240ms ease-out;
}
@keyframes at-notice-in {
  from { transform: translateY(-100%); opacity: 0; }
  to   { transform: none; opacity: 1; }
}
.at-notice-text {
  flex: 1 1 auto;
  min-width: 0;
}
.at-notice-link {
  color: #f1e9d6;
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--at-notice-accent) 70%, transparent);
  cursor: pointer;
}
.at-notice-action {
  flex: 0 0 auto;
  padding: 3px 12px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--at-notice-accent) 55%, #0c0c0c);
  background: color-mix(in srgb, var(--at-notice-accent) 22%, #0c0c0c);
  color: #f1e9d6;
  font: inherit;
  cursor: pointer;
}
.at-notice-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--at-notice-accent) 34%, #0c0c0c);
}
.at-notice-action:disabled {
  opacity: 0.6;
  cursor: default;
}
.at-notice-close {
  flex: 0 0 auto;
  background: none;
  border: none;
  color: #909090;
  cursor: pointer;
  font-size: 16px;
  padding: 4px 10px;
  border-radius: 4px;
  line-height: 1;
}
.at-notice-close:hover {
  background: rgba(255,255,255,0.08);
  color: #e6e6e6;
}
/* In a Chrome panel: the action in a row of its own, under the text. */
@media (max-width: 480px) {
  .at-notice { flex-wrap: wrap; padding: 6px 4px 6px 12px; font-size: 13px; }
  .at-notice-text { flex: 1 1 calc(100% - 60px); }
  .at-notice-close { order: 1; }
  .at-notice-action { order: 2; margin-bottom: 4px; }
}
@media (prefers-reduced-motion: reduce) {
  .at-notice-standalone { animation: none; }
}
`;

function injectNoticeStyles() {
  if (document.getElementById('at-notice-style')) return;
  const style = document.createElement('style');
  style.id = 'at-notice-style';
  style.textContent = NOTICE_CSS;
  document.head.appendChild(style);
}

function noticeElement(message, { action = null, link = null, onClose = null } = {}) {
  injectNoticeStyles();
  const el = document.createElement('div');
  el.className = 'at-notice';
  const text = document.createElement('span');
  text.className = 'at-notice-text';
  text.textContent = message;
  if (link) {
    const a = document.createElement('a');
    a.className = 'at-notice-link';
    a.href = '#';
    a.textContent = link.label;
    a.addEventListener('click', (event) => { event.preventDefault(); link.onClick(); });
    text.append(' ', a);
  }
  const close = document.createElement('button');
  close.className = 'at-notice-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.title = 'Dismiss';
  close.textContent = '✕';
  close.addEventListener('click', () => {
    el.remove();
    if (onClose) onClose();
  });
  el.append(text);
  if (action) {
    const button = document.createElement('button');
    button.className = 'at-notice-action';
    button.textContent = action.label;
    if (action.title) button.title = action.title;
    button.addEventListener('click', () => action.onClick(button));
    el.append(button);
  }
  el.append(close);
  return el;
}

function showNotice(message, { top = '0px', action = null, link = null, onClose = null } = {}) {
  const el = noticeElement(message, { action, link, onClose });
  el.classList.add('at-notice-standalone');
  el.style.top = top;
  document.body.appendChild(el);
  return el;
}

module.exports = { NOTICE_CSS, noticeElement, showNotice };
