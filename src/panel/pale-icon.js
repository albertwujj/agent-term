// Whether a page's icon is a light one, by its pixels (RGBA) as far as they cover what is under
// them. In dark mode a site can have a white one, as GitHub does.

const PALE = 0.45; // of white's light, on average: from here on it is lost on a light ground
const light = (value) => (value / 255) ** 2.2;

function isPale(pixels) {
  let covered = 0;
  let sum = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    const cover = pixels[at + 3] / 255;
    covered += cover;
    sum += cover * (0.2126 * light(pixels[at]) + 0.7152 * light(pixels[at + 1]) + 0.0722 * light(pixels[at + 2]));
  }
  return covered > 0 && sum / covered > PALE;
}

module.exports = { isPale };
