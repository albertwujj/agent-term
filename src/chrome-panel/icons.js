// The icons of pages, for AgentTerm's window to show with their titles (panel/cover.js). They
// are drawn here, small and as one kind of image, so that the window loads nothing from a site.
// With no access to the site, or no icon, there is none.

const SIZE = 32; // pixels: twice what it is shown at
const MOST = 200; // those kept

async function draw(address) {
  const answer = await fetch(address, { credentials: 'include', cache: 'force-cache' }); // as Chrome itself got it
  if (!answer.ok) return '';
  const file = URL.createObjectURL(await answer.blob());
  try {
    const image = new Image();
    image.src = file;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    canvas.getContext('2d').drawImage(image, 0, 0, SIZE, SIZE);
    return canvas.toDataURL('image/png');
  } finally { URL.revokeObjectURL(file); }
}

// changed(): one that was asked for is here.
export function createIcons({ changed }) {
  const icons = new Map(); // by address
  return {
    of({ favIconUrl: address }) {
      if (!address) return '';
      if (!icons.has(address)) {
        icons.set(address, '');
        if (icons.size > MOST) icons.delete(icons.keys().next().value);
        draw(address).then((icon) => { if (icon) { icons.set(address, icon); changed(); } }, () => {});
      }
      return icons.get(address);
    },
  };
}
