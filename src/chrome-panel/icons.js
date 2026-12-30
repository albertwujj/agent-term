// The icons of pages, for AgentTerm's window to show with their titles (panel/cover.js). They
// are drawn here, small and as one kind of image, so that the window loads nothing from a site.
// With no access to the site, or no icon, there is none.

import { isPale } from '../panel/pale-icon';

const SIZE = 32; // pixels: twice what it is shown at
const MOST = 200; // those kept
const NONE = { icon: '', pale: false };

async function draw(address) {
  const answer = await fetch(address, { credentials: 'include', cache: 'force-cache' }); // as Chrome itself got it
  if (!answer.ok) return NONE;
  const file = URL.createObjectURL(await answer.blob());
  try {
    const image = new Image();
    image.src = file;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, SIZE, SIZE);
    return { icon: canvas.toDataURL('image/png'), pale: isPale(context.getImageData(0, 0, SIZE, SIZE).data) };
  } finally { URL.revokeObjectURL(file); }
}

// changed(): one that was asked for is here. of(tab): { icon, pale }.
export function createIcons({ changed }) {
  const icons = new Map(); // by address
  return {
    of({ favIconUrl: address }) {
      if (!address) return NONE;
      if (!icons.has(address)) {
        icons.set(address, NONE);
        if (icons.size > MOST) icons.delete(icons.keys().next().value);
        draw(address).then((drawn) => { if (drawn.icon) { icons.set(address, drawn); changed(); } }, () => {});
      }
      return icons.get(address);
    },
  };
}
