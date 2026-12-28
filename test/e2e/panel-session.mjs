// For the tests of the Chrome panel that are about what comes once a session is in
// it: a panel opened on a tab that is with none shows none. This has one there, as
// the user would from the open sessions it lists: an expression for the panel, true
// once it is pressed. name: how that window is called there, or the first.
export const haveSession = (name = '') => `(async () => {
  for (let i = 0; i < 200; i += 1) {
    const its = [...document.querySelectorAll('#sheet button.open')].find((one) => one.firstChild.textContent.includes(${JSON.stringify(name)}));
    if (its) { its.click(); return true; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('no session to have: ' + document.getElementById('sheet').textContent);
})()`;
