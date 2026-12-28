// For the tests of the Chrome panel that are about what comes once a session is in
// it: a panel opened on a tab that is with none shows none. This has one there, as
// the user would from the list of sessions: an expression for the panel, true once it
// is pressed. name: how that window is called there, or the first.
export const haveSession = (name = '') => `(async () => {
  const sheet = document.getElementById('sheet');
  const buttons = () => [...sheet.querySelectorAll(':scope > button')];
  for (let i = 0; i < 200; i += 1) {
    if (buttons().some((one) => one.textContent === 'Cancel')) {
      const its = buttons().find((one) => one.textContent.startsWith(${JSON.stringify(name)}));
      if (its) { its.click(); return true; }
    } else if (/No session in this tab/.test(sheet.textContent)) document.getElementById('others').click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no session to have: ' + sheet.textContent);
})()`;
