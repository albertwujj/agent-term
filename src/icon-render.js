// Per-window taskbar icon renderer.
//
// The icon shows the first N letters of the user's prompt in light grey
// (matching Windows taskbar button text), with a hue-colored pill underline
// pinned to the bottom edge. Together with the window title (which carries
// the rest of the prompt), the taskbar button reads continuously:
//   [icon: "Mig"] + "rate the database…" = "Migrate the database…"
//
// This module exports the pure-function pieces used by both production
// (src/main.js) and the local preview (scripts/preview-icon-and-thumbnail.js)
// so the preview is guaranteed to match what ships.

const ICON_OKLCH_L = 65;            // %, lightness
// Chroma 0.27 puts hues in primary-color recognition territory at L=65:
// near-30° reads as true red, ~150° as green, ~240° as blue, with vivid
// orange / teal / purple / magenta between. Marginal sRGB gamut-mapping
// occurs at yellow-green (~90-120°) and deep purple (~270°) but the
// rendered colors stay distinct and "common-color"-recognizable.
const ICON_OKLCH_C = 0.27;          // chroma
const ICON_LETTERS_N = 3;           // chars shown in the icon (default; renderer may use 4 if it fits)
const ICON_LETTERS_N_MAX = 4;       // upper bound: try 4 letters first if they fit at target font
// Max chars of the "rest" portion of the prompt that we put into the
// window title (via mainWindow.setTitle). The thumbnail popup's title
// strip is OS-rendered and would otherwise truncate mid-word on long
// titles. By picking a value low enough to always fit, we guarantee the
// chrome top of the popup never truncates — and we know exactly where
// the visible portion ends, so the thumbnail card can pick up cleanly
// from char TASKBAR_TITLE_REST_MAX without overlapping what's already
// visible above. Conservative: 25 chars fits in a typical 280px popup
// title strip at common DPI configs.
const TASKBAR_TITLE_REST_MAX = 25;

// Extract the first N identity characters of the prompt (skipping leading
// punctuation like '"' or '✻ ') plus the "rest" — everything past those N
// chars. Digits count: a compact issue/change number is often the most useful
// identity left after a URL's routing noise has been removed.
// The first letter is uppercased; subsequent chars preserve original case.
// Default N=3: icon shows the first 3 chars, title shows the rest, so the
// taskbar button reads "[icon: Mig] + 'rate the database schema'" =
// "Migrate the database schema" continuously.
function firstLettersAndRest(prompt, n = ICON_LETTERS_N) {
  // Empty / no-alphanumeric prompts return blank letters; the icon renderer
  // draws a "pill-only" placeholder in that case (hue identity preserved,
  // no question-mark text).
  if (!prompt) return { letters: '', rest: '' };
  const idx = prompt.search(/[A-Za-z0-9]/);
  if (idx < 0) return { letters: '', rest: prompt };
  let letters = prompt[idx].toUpperCase();
  let restStart = idx + 1;
  for (let i = 1; i < n && restStart < prompt.length; i++) {
    letters += prompt[restStart];
    restStart++;
  }
  return { letters, rest: prompt.slice(restStart) };
}

// Build candidate letter strings for the icon, longest first. Used by
// iconRenderScript: at the target font size, the renderer picks the longest
// candidate that fits without truncation, falling back to fewer letters when
// the prompt's leading glyphs are too wide. Pairs naturally with `restFor`
// below so the title-bar text stays consistent with whatever candidate the
// icon actually drew.
function letterCandidates(prompt) {
  const out = [];
  for (let n = ICON_LETTERS_N_MAX; n >= ICON_LETTERS_N - 1; n--) {
    out.push(firstLettersAndRest(prompt, n).letters);
  }
  return out;
}

// Build the canvas script that draws the icon. Run via
// webContents.executeJavaScript(); returns a base64 PNG data URL.
//
// Layout strategy:
//   · Hue underline pill is pinned to the bottom edge of the icon.
//   · Letters are cap-centered (cap midline at icon center) so they sit at
//     the same vertical position as the adjacent Windows taskbar button text
//     (which the OS centers in the button row).
//   · Letters are drawn as far right as physically possible: the right
//     side bearing (empty space inside the rightmost glyph's em-box) is
//     measured and used as a positive offset on the textAlign=right anchor,
//     so the actual letter ink lands flush with the icon's right edge. Any
//     advance that overshoots the canvas falls into the empty bearing — no
//     ink gets clipped.
//   · The renderer picks the longest letter candidate (e.g., 4 letters
//     before falling back to 3) that fits the icon's width at the target
//     font size. No truncation: if 4 don't fit, we use 3.
//
// `letterCandidatesArr` is an ordered list of strings, longest first, e.g.
// ['Migr', 'Mig', 'Mi']. Built by letterCandidates(prompt) above.
function iconRenderScript(hue, letterCandidatesArr) {
  const fill = `oklch(${ICON_OKLCH_L}% ${ICON_OKLCH_C} ${hue})`;
  const candidates = (Array.isArray(letterCandidatesArr) && letterCandidatesArr.length > 0)
    ? letterCandidatesArr
    : ['???'];
  return `(function(){
    const C = 256;
    const c = document.createElement('canvas');
    c.width = C; c.height = C;
    const ctx = c.getContext('2d');

    // Hue pill: thickness ~10% of icon (~2.5px effective on a 24px icon),
    // anchored flush to the bottom edge.
    const ulPx = Math.round(C * 0.105);
    const ulY  = C - ulPx;
    const ulGap = Math.max(3, Math.round(C * 0.018));  // baseline-to-pill clearance for descenders
    const halfBudget = C / 2 - ulPx - ulGap;            // vertical budget below cap midline before the pill

    const fontFamily = '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, Helvetica, Arial, sans-serif';
    // Target font: cap height ~10 effective px on a 24px icon — slightly
    // larger than Windows taskbar button text (cap ~8.5 effective px) so
    // the icon letters read as emphasized but in the same family.
    const targetFontPx = Math.round(C * 0.6);
    // Tiny left safety margin so anti-aliased pixels from the leftmost
    // letter never get clipped at x=0 by the canvas boundary.
    const leftMargin = Math.round(C * 0.02);
    const maxInkWidth = C - leftMargin;

    const candidates = ${JSON.stringify(candidates)};

    // Helper: measure a candidate at a given font size. Returns the metrics
    // and a width-fit decision. We use actualBoundingBoxLeft/Right (the
    // actual ink span) rather than the font's advance width — advance
    // includes right-side bearing whitespace that doesn't visually count
    // against fitting, so we'd otherwise reject 4-letter sets that fit ink-wise.
    function measure(letters, fontPx) {
      ctx.font = '400 ' + fontPx + 'px ' + fontFamily;
      const m = ctx.measureText(letters);
      const capH = m.actualBoundingBoxAscent;
      const descH = m.actualBoundingBoxDescent;
      // ink span in pixels; with textAlign=left default, BB-left is negative
      // (ink is right of the left-edge anchor) and BB-right is positive.
      const inkWidth = m.actualBoundingBoxRight + m.actualBoundingBoxLeft;
      const rightSideBearing = m.width - m.actualBoundingBoxRight;
      const fitsHeight = (capH / 2) + descH <= halfBudget;
      const fitsWidth = inkWidth <= maxInkWidth;
      return { m, capH, descH, inkWidth, rightSideBearing, fitsHeight, fitsWidth };
    }

    // Pick the longest candidate that fits at the target font without
    // shrinking. If even the shortest doesn't fit, shrink the font for the
    // shortest candidate.
    let chosen = null;
    for (const cand of candidates) {
      const r = measure(cand, targetFontPx);
      if (r.fitsHeight && r.fitsWidth) {
        chosen = { letters: cand, fontPx: targetFontPx, ...r };
        break;
      }
    }
    if (!chosen) {
      const fallback = candidates[candidates.length - 1];
      let fontPx = targetFontPx - 2;
      while (fontPx > 20) {
        const r = measure(fallback, fontPx);
        if (r.fitsHeight && r.fitsWidth) {
          chosen = { letters: fallback, fontPx, ...r };
          break;
        }
        fontPx -= 2;
      }
    }
    if (!chosen) return JSON.stringify({ url: c.toDataURL('image/png'), n: 0 });

    // ---- Blank state: no letters, render only the hue pill spanning the
    // ---- full width of the icon. Pre-prompt placeholder — the hue is
    // ---- visible from the moment the CLI boots, no "???" text shown.
    if (!chosen.letters || chosen.letters.length === 0) {
      const ulRight = C;
      const ulLeft = 0;
      const r = ulPx / 2;
      ctx.fillStyle = ${JSON.stringify(fill)};
      ctx.beginPath();
      ctx.moveTo(ulLeft + r, ulY);
      ctx.arcTo(ulRight, ulY, ulRight, ulY + r, r);
      ctx.lineTo(ulRight, ulY + ulPx - r);
      ctx.arcTo(ulRight, ulY + ulPx, ulRight - r, ulY + ulPx, r);
      ctx.lineTo(ulLeft + r, ulY + ulPx);
      ctx.arcTo(ulLeft, ulY + ulPx, ulLeft, ulY + ulPx - r, r);
      ctx.lineTo(ulLeft, ulY + r);
      ctx.arcTo(ulLeft, ulY, ulLeft + r, ulY, r);
      ctx.closePath();
      ctx.fill();
      return JSON.stringify({ url: c.toDataURL('image/png'), n: 0 });
    }

    // ---- draw the letters, ink flush right ----
    // textAlign=right anchors at the right edge of the advance box; ink
    // ends rightSideBearing pixels left of that. Push the anchor right by
    // rightSideBearing so the ink's right edge lands at x=C.
    ctx.font = '400 ' + chosen.fontPx + 'px ' + fontFamily;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#cccccc';
    const baseline = C / 2 + chosen.capH / 2;     // cap-centered
    ctx.fillText(chosen.letters, C + chosen.rightSideBearing, baseline);

    // ---- hue pill underline, spanning the actual ink width ----
    const ulRight = C;
    const ulLeft = ulRight - chosen.inkWidth;
    const r = ulPx / 2;
    ctx.fillStyle = ${JSON.stringify(fill)};
    ctx.beginPath();
    ctx.moveTo(ulLeft + r, ulY);
    ctx.arcTo(ulRight, ulY, ulRight, ulY + r, r);
    ctx.lineTo(ulRight, ulY + ulPx - r);
    ctx.arcTo(ulRight, ulY + ulPx, ulRight - r, ulY + ulPx, r);
    ctx.lineTo(ulLeft + r, ulY + ulPx);
    ctx.arcTo(ulLeft, ulY + ulPx, ulLeft, ulY + ulPx - r, r);
    ctx.lineTo(ulLeft, ulY + r);
    ctx.arcTo(ulLeft, ulY, ulLeft + r, ulY, r);
    ctx.closePath();
    ctx.fill();

    // Return both the data URL AND the chosen letter count so the caller
    // can keep the window title's "rest" consistent — if the icon used
    // 4 letters, the title should start from index 4 (not 3) so the user
    // doesn't see the same character appear in both the icon and the title.
    return JSON.stringify({ url: c.toDataURL('image/png'), n: chosen.letters.length });
  })()`;
}

// macOS Dock tile renderer.
//
// The Dock has no adjacent title text and a translucent background that
// flips with the wallpaper and the light/dark appearance, so the Windows
// chip above (grey letters on transparency, pill underline) would be
// illegible there. The Dock form is the original recipe from the design
// history: a rounded square filled with the session hue, drawn on Apple's
// icon grid (the tile occupies 824/1024 of the canvas, ~22% corner radius)
// so it sits at the same size as neighbouring app icons. The prompt's
// leading letters are set in white at the centre. The tile fills in as the
// session takes shape: from the first frame it is the app tile, three rows in
// session colours on a neutral dark tile, the picker's list (that window is
// most often used to pick a session, or to type a CLI name); the CLI's brand
// glyph replaces the rows once a CLI is running; the first prompt lights the
// tile up with the hue, and the user's first words put their letters in place
// of the glyph (session-identity.js). A shell with no CLI has a prompt, >_.
//
// The hue fill keeps the chip's L/C (see chrome-bar.js / sessions-picker.js,
// which paint the same oklch(65% 0.27 h)) with a gentle top-to-bottom
// lightness gradient around it, so the Dock colour is the in-app colour.
//
// Rendered at 512px: the Dock's largest tile (128pt, magnified) is 256px on
// a Retina display and Cmd-Tab is the same size, so 512 leaves 2x headroom
// while the one-time PNG round trip stays small.
const DOCK_ICON_PX = 512;

// The app tile's three rows, in hues from the rotation chosen to sit apart
// from each other without reading as a red-green-blue triad.
const APP_TILE_ROW_HUES = [336, 192, 72];

// Dock letters stand alone (no title continues them, unlike the Windows
// chip), so a candidate never ends in whitespace or in a lone letter of a
// new word: "In c" → "In", "Why " → "Why". Same shape as letterCandidates
// (longest first, shortest last) so the fit policy below reads it the same.
function dockLetterCandidates(prompt) {
  return letterCandidates(prompt).map(c => c.replace(/\s+\S$/, '').trimEnd());
}

// A shell's prompt, >_, `size` wide and centred on (cx, cy), for the Dock tile
// and the Windows icon alike. `stroke` is a share of the size.
function shellGlyph(cx, cy, size, color, stroke = 0.15) {
  return `
    ctx.strokeStyle = ${JSON.stringify(color)};
    ctx.lineWidth = ${size} * ${stroke};
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(${cx} - ${size} * 0.42, ${cy} - ${size} * 0.32);
    ctx.lineTo(${cx} - ${size} * 0.08, ${cy});
    ctx.lineTo(${cx} - ${size} * 0.42, ${cy} + ${size} * 0.32);
    ctx.moveTo(${cx} + ${size} * 0.06, ${cy} + ${size} * 0.32);
    ctx.lineTo(${cx} + ${size} * 0.42, ${cy} + ${size} * 0.32);
    ctx.stroke();`;
}

// The prompt as the tile has it while the pointer is on a tile (dock-hover.js):
// from its first word on, in capital as the letters are. Longer than any tile holds.
const DOCK_WORDS_MAX = 160;
function dockWords(prompt) {
  const start = (prompt || '').search(/[\p{L}\p{N}]/u);
  if (start < 0) return '';
  const words = [...prompt.slice(start).replace(/\s+/g, ' ')].slice(0, DOCK_WORDS_MAX);
  return words[0].toUpperCase() + words.slice(1).join('');
}

// Lines of whole words, `max` of them at most; a word too long for a line, as a folder's
// name can be, breaks after a hyphen or the like, and without one, or in a sentence
// without spaces, where the line ends. It runs in the page too.
function wrapWords(text, fits, max) {
  const lines = [];
  let rest = [...text];
  while (rest.length && lines.length < max) {
    let end = rest.length;
    while (end > 1 && !fits(rest.slice(0, end).join(''))) end -= 1;
    if (end < rest.length && rest[end] !== ' ') {
      const space = rest.lastIndexOf(' ', end);
      const joint = rest.slice(0, end).findLastIndex((letter) => '-_.'.includes(letter));
      if (space > 0) end = space;
      else if (joint > 0) end = joint + 1;
    }
    lines.push(rest.slice(0, end).join(''));
    rest = rest.slice(end);
    if (rest[0] === ' ') rest.shift();
  }
  return lines;
}

// Returns the canvas script for executeJavaScript (same contract as
// iconRenderScript: a JSON string { url, n }). With neither a hue nor a
// brand glyph it draws the app tile, or a shell's. The glyph is for a tile
// with no letters, as before a prompt, or for one in Chinese. With words, from
// dockWords, the answer has a second tile, `words`: the prompt in place of the
// letters, with those letters in white where they are in it. Before any CLI they
// are the folder's name, all in white, as the tile is dark.
function dockIconScript({ hue = null, letterCandidates: letterCandidatesArr = null, brandSvg: glyph = null, shell = false, words = '' } = {}) {
  const hasHue = typeof hue === 'number' && Number.isFinite(hue);
  const candidates = (Array.isArray(letterCandidatesArr) && letterCandidatesArr.length > 0)
    ? letterCandidatesArr
    : [];
  const brandSvg = candidates.some(Boolean) ? null : glyph;
  const fillTop = hasHue
    ? `oklch(${ICON_OKLCH_L + 4}% ${ICON_OKLCH_C} ${hue})`
    : 'oklch(40% 0.012 260)';
  const fillBottom = hasHue
    ? `oklch(${ICON_OKLCH_L - 4}% ${ICON_OKLCH_C} ${hue})`
    : 'oklch(33% 0.012 260)';
  return `(async function(){
    const C = ${DOCK_ICON_PX};
    const c = document.createElement('canvas');
    c.width = C; c.height = C;
    const ctx = c.getContext('2d');
    const fontFamily = 'system-ui, -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif';

    // Apple's macOS icon grid: the tile is 824/1024 of the canvas, centred,
    // with a corner radius near 22.4% of the tile edge.
    const tile = Math.round(C * 824 / 1024);
    const pad = Math.round((C - tile) / 2);
    const radius = Math.round(tile * 0.2237);

    ctx.beginPath();
    ctx.moveTo(pad + radius, pad);
    ctx.arcTo(pad + tile, pad, pad + tile, pad + radius, radius);
    ctx.lineTo(pad + tile, pad + tile - radius);
    ctx.arcTo(pad + tile, pad + tile, pad + tile - radius, pad + tile, radius);
    ctx.lineTo(pad + radius, pad + tile);
    ctx.arcTo(pad, pad + tile, pad, pad + tile - radius, radius);
    ctx.lineTo(pad, pad + radius);
    ctx.arcTo(pad, pad, pad + radius, pad, radius);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, pad, 0, pad + tile);
    grad.addColorStop(0, ${JSON.stringify(fillTop)});
    grad.addColorStop(1, ${JSON.stringify(fillBottom)});
    ctx.fillStyle = grad;
    ctx.fill();

    const cx = pad + tile / 2;
    const cy = pad + tile / 2;

    const hasHue = ${hasHue};
    const words = ${JSON.stringify(words)};
    const plate = document.createElement('canvas');
    if (words) {
      plate.width = C; plate.height = C;
      plate.getContext('2d').drawImage(c, 0, 0);
    }
    ${wrapWords}
    function wordsTile(n) {
      if (!words) return null;
      const on = plate.getContext('2d');
      const weigh = (weight) => { on.font = weight + ' ' + Math.round(tile * 0.155) + 'px ' + fontFamily; };
      on.textBaseline = 'middle';
      on.letterSpacing = (tile * 0.0026) + 'px';
      weigh(500);
      const lines = wrapWords(words, (line) => on.measureText(line).width <= tile * 0.92, 4);
      const first = n ? lines[0].search(/[A-Za-z0-9]/) : -1; // where the letters are
      lines.forEach((line, i) => {
        const cut = i || first < 0 ? [line, '', ''] : [line.slice(0, first), line.slice(first, first + n), line.slice(first + n)];
        const width = (part, k) => { weigh(k === 1 ? 700 : 500); return on.measureText(part).width; };
        let x = cx - cut.reduce((sum, part, k) => sum + width(part, k), 0) / 2;
        cut.forEach((part, k) => {
          const wide = width(part, k);
          on.fillStyle = k === 1 || !hasHue ? '#ffffff' : '#000000';
          on.fillText(part, x, cy + (i - (lines.length - 1) / 2) * tile * 0.19);
          x += wide;
        });
      });
      return plate.toDataURL('image/png');
    }

    const brandSvg = ${JSON.stringify(brandSvg || '')};
    if (${!!shell}) {
      ${shellGlyph('cx', 'cy', '(tile * 0.56)', '#ffffff')}
      return JSON.stringify({ url: c.toDataURL('image/png'), n: 0, words: wordsTile(0) });
    }
    if (!hasHue && !brandSvg) {
      // App tile: the picker's list, three rows in session colours with
      // the widths of text lines, the block centred on the widest row.
      const rowColors = ${JSON.stringify(APP_TILE_ROW_HUES.map(h => `oklch(${ICON_OKLCH_L}% ${ICON_OKLCH_C} ${h})`))};
      const widths = [0.56, 0.40, 0.48];
      const rh = tile * 0.09;
      const rg = tile * 0.09;
      const total = 3 * rh + 2 * rg;
      const x0 = cx - tile * Math.max(...widths) / 2;
      for (let i = 0; i < 3; i++) {
        const y = cy - total / 2 + i * (rh + rg);
        ctx.fillStyle = rowColors[i];
        ctx.beginPath();
        ctx.roundRect(x0, y, tile * widths[i], rh, rh / 2);
        ctx.fill();
      }
      return JSON.stringify({ url: c.toDataURL('image/png'), n: 0, rows: true, words: wordsTile(0) });
    }
    if (brandSvg) {
      const img = new Image();
      try {
        await new Promise((res, rej) => {
          img.onload = res; img.onerror = rej;
          img.src = 'data:image/svg+xml;base64,' + btoa(brandSvg);
        });
      } catch (err) {
        return JSON.stringify({ url: c.toDataURL('image/png'), n: 0 });
      }
      const drawSize = Math.round(tile * 0.58);
      ctx.drawImage(img, Math.round(cx - drawSize / 2), Math.round(cy - drawSize / 2), drawSize, drawSize);
      return JSON.stringify({ url: c.toDataURL('image/png'), n: 0, words: wordsTile(0) });
    }

    const candidates = ${JSON.stringify(candidates)};
    const targetFontPx = Math.round(tile * 0.44);
    const maxInkWidth = Math.round(tile * 0.82);

    function measure(letters, fontPx) {
      ctx.font = '600 ' + fontPx + 'px ' + fontFamily;
      const m = ctx.measureText(letters);
      const inkWidth = m.actualBoundingBoxRight + m.actualBoundingBoxLeft;
      return { capH: m.actualBoundingBoxAscent, inkWidth, fitsWidth: inkWidth <= maxInkWidth };
    }

    // Longest candidate that fits at the target size, so tiles share one
    // letter height. Unlike the Windows chip there is no adjacent text to
    // match, so a wide default set ("Why") shrinks a little rather than
    // dropping a letter; only then does the shortest set shrink freely.
    // candidates run longest first and end with the shortest reach-down
    // set; that last one is the fallback, tried only after the others.
    const reach = candidates.slice(0, -1);
    let chosen = null;
    for (const cand of reach) {
      if (!cand) continue;
      const r = measure(cand, targetFontPx);
      if (r.fitsWidth) { chosen = { letters: cand, fontPx: targetFontPx, ...r }; break; }
    }
    if (!chosen) {
      const floor = Math.round(targetFontPx * 0.85);
      outer: for (const cand of reach.slice(1)) {
        if (!cand) continue;
        for (let fontPx = targetFontPx - 4; fontPx >= floor; fontPx -= 4) {
          const r = measure(cand, fontPx);
          if (r.fitsWidth) { chosen = { letters: cand, fontPx, ...r }; break outer; }
        }
      }
    }
    if (!chosen) {
      const fallback = candidates.filter(Boolean).pop() || '';
      let fontPx = targetFontPx - 4;
      while (fallback && fontPx > 40) {
        const r = measure(fallback, fontPx);
        if (r.fitsWidth) { chosen = { letters: fallback, fontPx, ...r }; break; }
        fontPx -= 4;
      }
    }
    if (!chosen) return JSON.stringify({ url: c.toDataURL('image/png'), n: 0 });

    ctx.font = '600 ' + chosen.fontPx + 'px ' + fontFamily;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(chosen.letters, cx, cy + chosen.capH / 2);   // cap-centred
    return JSON.stringify({ url: c.toDataURL('image/png'), n: chosen.letters.length, words: wordsTile(chosen.letters.length) });
  })()`;
}

// Split the "rest" portion of a prompt into the part that fits in the
// chrome top (taskbar button title, set via mainWindow.setTitle) and the
// overflow that picks up where chrome top leaves off. Two strategies:
//   · Word boundary: scan back for any non-word character (whitespace OR
//     punctuation — ./;,:- etc., everything matched by \W) within the
//     first `maxLen` chars; if one sits at ≥70% of the limit, cut there.
//     Counting punctuation as a break candidate (not just whitespace)
//     means URLs and paths split at their natural separators, so almost
//     every realistic prompt finds a clean cut without falling through
//     to the mid-character fallback. Whitespace gets consumed by the
//     cut; other non-word characters stay attached to the title side so
//     the URL/path reads as "host.com/" + "path" rather than the slash
//     jumping to the next surface.
//   · Mid-character (fallback): no usable break point in the window.
//     Cut at exactly `maxLen` and let the caller decorate both halves
//     with '…'. This branch is acceptable on the taskbar button because
//     horizontal space is severely limited — wider surfaces (thumbnail
//     card, live preview) never need it; their renderer word-wraps with
//     the same \W boundary definition and accepts visual overflow over
//     a mid-word data cut.
// Returns: { title, overflow, midWord }. Caller decides what to do with
// midWord (typically: append/prepend '…' decorations).
function splitChromeTopAndOverflow(rest, maxLen) {
  if (!rest) return { title: '', overflow: '', midWord: false };
  if (rest.length <= maxLen) {
    return { title: rest, overflow: '', midWord: false };
  }
  const tail = rest.slice(0, maxLen);
  let cut = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (/\W/.test(tail[i])) { cut = i; break; }
  }
  if (cut >= maxLen * 0.7) {
    if (/\s/.test(tail[cut])) {
      return {
        title:    rest.slice(0, cut),
        overflow: rest.slice(cut + 1),
        midWord:  false,
      };
    }
    return {
      title:    rest.slice(0, cut + 1),
      overflow: rest.slice(cut + 1),
      midWord:  false,
    };
  }
  return {
    title:    rest.slice(0, maxLen),
    overflow: rest.slice(maxLen),
    midWord:  true,
  };
}

// Compact URLs and file paths for size-constrained taskbar/preview display.
// The taskbar button has very little horizontal room (icon chip + ~30 chars
// of title text on a typical Windows taskbar), and a verbose prompt that
// includes "https://github.com/owner/repo/issues/12345" or
// "/home/me/proj/src/sub/file.py" leaves no room for the rest of the prompt.
//
// Conservative substitutions, scoped to compact identity surfaces:
//   · URLs:   https://host.com/path/1234 → 1234
//             A numeric leaf is already a compact, distinctive identifier,
//             so it stays whole. Other leaves keep only their last two chars;
//             root URLs fall back to the host stem.
//             Applied per-URL so multiple URLs in one prompt each shorten.
//   · A prompt made only of an @-mentioned workflow and a target URL uses
//     the URL's compact identity. The workflow is shared scaffolding, not what
//     distinguishes one taskbar button from another.
//   · Paths:  /a/b/c/d/file.ext  → file
//             ~/a/b/file.py      → file
//             src/file.js        → file
//             @file.ext          → file
//             Preserves the filename stem so identity ("I was editing
//             main") survives without extension noise.
//
// In-app chrome, picker rows, and tooltips keep the verbatim prompt. The
// live-preview footer also keeps stripped refs verbatim for verification.
function truncatePathsForTaskbar(text) {
  return extractPathsAndUrls(text).text.replace(/\s+/g, ' '); // a prompt can have lines
}

// Same substitutions as truncatePathsForTaskbar but ALSO returns the
// originals so the live-preview footer can surface them as verbatim
// references. Three ref kinds:
//   · url:     https://host.com/path/1234 → 1234
//   · path:    /a/b/c/file.ext          → file
//   · mention: @scope/file.ext          → file        (scope and @ dropped)
// The @-mention form covers Claude Code / Cursor style file refs like
// "@ai/build-api-guide.md": scope and marker are collapsible noise when
// space is tight, and the filename stem is the human identifier.
function extractPathsAndUrls(text) {
  if (typeof text !== 'string' || !text) return { text: '', refs: [] };
  const refs = [];
  function stripFileExtension(filename) {
    const dot = filename.lastIndexOf('.');
    // Keep dotfiles like ".env" readable; they don't have a stem before the dot.
    return dot > 0 ? filename.slice(0, dot) : filename;
  }
  function compactHostname(hostname) {
    if (!hostname) return '';
    const clean = hostname.replace(/^\[|\]$/g, '');
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean) || clean.includes(':')) {
      return clean;
    }
    const labels = clean.split('.').filter(Boolean);
    if (labels.length <= 1) return clean;
    labels.pop();
    return labels.join('.');
  }
  function compactUrl(url) {
    // Gerrit appends a patch-set number to a change URL. The change is
    // the task identity; its last path segment may only be the revision.
    const change = String(url.pathname || '').match(/\/c\/.+\/\+\/(\d+)(?:\/\d+)?\/?$/);
    if (change) return change[1];
    const segments = String(url.pathname || '').split('/').filter(Boolean);
    if (segments.length > 0) {
      const last = segments[segments.length - 1];
      let decoded = last;
      try { decoded = decodeURIComponent(last); } catch {}
      const stem = stripFileExtension(decoded) || decoded;
      if (/^\d+$/.test(stem)) return stem;
      return stem ? `…${stem.slice(-2)}` : stem;
    }
    return compactHostname(url.hostname);
  }
  function compactPath(pathStr) {
    const trailingSlash = pathStr.endsWith('/');
    const body = trailingSlash ? pathStr.slice(0, -1) : pathStr;
    const slashSegments = body.split('/');
    const lastSlashSegment = slashSegments[slashSegments.length - 1] || '';
    const backslashSegments = lastSlashSegment.split('\\');
    const filename = backslashSegments[backslashSegments.length - 1] || '';
    if (!filename || filename === '~') return null;
    const displayName = trailingSlash ? filename : stripFileExtension(filename);
    return `${displayName}${trailingSlash ? '/' : ''}`;
  }
  // Boundaries: whitespace, start/end, OR quote chars (single, double,
  // backtick). Quoted paths like `'/mnt/foo/bar.md'` are common in user
  // prompts (escaping spaces or just for emphasis) and we want to strip
  // them too. Quote chars are kept around the substitution so the
  // resulting text reads as the user wrote it ("'bar.md'").
  let out = text.replace(/https?:\/\/[^\s`'"]+/gi, (match) => {
    let display = '';
    try { display = compactUrl(new URL(match)); } catch {}
    if (!display) return match;
    refs.push({ kind: 'url', full: match });
    return display;
  });
  out = out.replace(/(^|[\s`'"])([/~][^\s`'"]+)(?=$|[\s`'"])/g, (match, lead, pathStr) => {
    const displayName = compactPath(pathStr);
    if (!displayName) return match;
    refs.push({ kind: 'path', full: pathStr });
    return `${lead}${displayName}`;
  });
  out = out.replace(/(^|[\s`'"])((?:\.{1,2}\/)?(?:[A-Za-z0-9_.-]+\/)+[^\s\/`'"]+\.[^\s\/`'"]+)(?=$|[\s`'"])/g, (match, lead, pathStr) => {
    const displayName = compactPath(pathStr);
    if (!displayName) return match;
    refs.push({ kind: 'path', full: pathStr });
    return `${lead}${displayName}`;
  });
  out = out.replace(/(^|[\s`'"])(@[^\s@`'"]+)(?=$|[\s`'"])/g, (match, lead, mentionStr) => {
    const displayName = compactPath(mentionStr.slice(1));
    if (!displayName) return match;
    refs.push({ kind: 'mention', full: mentionStr });
    return `${lead}${displayName}`;
  });
  // A bare workflow reference followed by one URL is an invocation shape,
  // not a prose identity. Prefer the target's compact leaf so prompts such as
  // "@ai/tasks/fix-ticket.md https://.../10427036" become "10427036": the
  // icon can carry "104" and the adjacent title can carry "27036".
  // Older capture could record the mention-picker query and the URL as
  // separate prompts. The short-identity fold joins those with " · ".
  // Recognize that exact two-part shape on display as well, keeping the
  // recorded prompt and original references intact.
  const invocation = text.match(/^\s*@[^\s@`'"]+\s+(?:·\s+)?(https?:\/\/[^\s`'"]+)\s*$/i);
  if (invocation) {
    try { out = compactUrl(new URL(invocation[1])); } catch {}
  }
  return { text: out, refs };
}

// Windows taskbar icon before any CLI (picker open, or a CLI with no mark):
// the picker's list, the same three rows as the Dock app
// tile, drawn on transparency in the chip's style and sized like the brand
// glyph (about three quarters of the canvas).
function pickerIconScript() {
  const colors = APP_TILE_ROW_HUES.map(h => `oklch(${ICON_OKLCH_L}% ${ICON_OKLCH_C} ${h})`);
  return `(function(){
    const C = 256;
    const c = document.createElement('canvas');
    c.width = C; c.height = C;
    const ctx = c.getContext('2d');
    const colors = ${JSON.stringify(colors)};
    const widths = [0.74, 0.53, 0.63];
    const rh = C * 0.13;
    const rg = C * 0.10;
    const total = 3 * rh + 2 * rg;
    const x0 = (C - C * Math.max(...widths)) / 2;
    for (let i = 0; i < 3; i++) {
      const y = C / 2 - total / 2 + i * (rh + rg);
      ctx.fillStyle = colors[i];
      ctx.beginPath();
      ctx.roundRect(x0, y, C * widths[i], rh, rh / 2);
      ctx.fill();
    }
    return JSON.stringify({ url: c.toDataURL('image/png'), rows: true });
  })()`;
}

// And of a plain shell: its prompt on a grey tile, as in the Dock. Without the tile
// its two strokes read as more of the button's text, whatever their size.
function shellIconScript() {
  return `(function(){
    const C = 256;
    const c = document.createElement('canvas');
    c.width = C; c.height = C;
    const ctx = c.getContext('2d');
    const tile = C * 0.8;
    const pad = (C - tile) / 2;
    ctx.fillStyle = 'oklch(42% 0.012 260)';
    ctx.beginPath();
    ctx.roundRect(pad, pad, tile, tile, tile * 0.2);
    ctx.fill();
    ${shellGlyph('(C / 2)', '(C / 2)', '(C * 0.5)', '#ffffff', 0.16)}
    return JSON.stringify({ url: c.toDataURL('image/png') });
  })()`;
}

module.exports = {
  ICON_OKLCH_L,
  ICON_OKLCH_C,
  shellIconScript,
  pickerIconScript,
  ICON_LETTERS_N,
  ICON_LETTERS_N_MAX,
  TASKBAR_TITLE_REST_MAX,
  firstLettersAndRest,
  letterCandidates,
  iconRenderScript,
  DOCK_ICON_PX,
  dockIconScript,
  dockLetterCandidates,
  dockWords,
  wrapWords,
  truncatePathsForTaskbar,
  extractPathsAndUrls,
  splitChromeTopAndOverflow,
};
