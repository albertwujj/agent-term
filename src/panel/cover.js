// What the window shows where its terminal is while a Chrome panel has it: that
// it is there, and the way to have it back. It lies on the terminal and under
// the viewers' bands, so a document or a review opened from the panel is read
// here as before.

function createPanelCover({ takeBack }) {
  let el = null;
  function build() {
    const cover = document.createElement('div');
    cover.className = 'at-panel-cover';
    cover.style.cssText = 'position:fixed;inset:var(--at-view-top,0px) 0 0 0;z-index:5;display:flex;flex-direction:column;'
      + 'align-items:center;justify-content:center;gap:14px;background:#0c0c0c;color:#9aa0a6;'
      + 'font:15px system-ui,-apple-system,"Segoe UI",sans-serif;';
    const words = document.createElement('div');
    words.textContent = 'This terminal is in Chrome';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Take back';
    button.style.cssText = 'font:inherit;color:#e8eaed;background:#26282c;border:1px solid #3c4043;'
      + 'border-radius:6px;padding:7px 16px;cursor:pointer;';
    button.addEventListener('click', takeBack);
    cover.append(words, button);
    return cover;
  }
  return {
    show(on) {
      if (on && !el) { el = build(); document.body.appendChild(el); }
      else if (!on && el) { el.remove(); el = null; }
    },
  };
}

module.exports = { createPanelCover };
