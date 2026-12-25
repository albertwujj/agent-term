// AgentTerm's own pages that the app links to, by name. A link opens the page of
// the clone AgentTerm runs from, in its document viewer: it is on the machine
// already, at the version that runs.
//
// The source names no repository's address, only the docs do. Who hosts a copy of
// the repos then has the docs alone to change, and a prompt that has an agent clone
// one sends it to the setup page for the address (loop-install.js, voice-prompt.js).

const SETUP_PAGE = 'docs/setup.md';
const COMPONENTS_STEP = 'Add the local components';

const HELP_PAGES = {
  chromePanel: { file: 'docs/chrome-panel.md' },
  ide: { file: 'docs/ide.md' },
  setupTerminal: { file: SETUP_PAGE, section: 'install-the-terminal' },
  setupComponents: { file: SETUP_PAGE, section: 'add-the-local-components' },
};

const isHelpPage = (name) => Object.hasOwn(HELP_PAGES, name);

// `root`: the clone. As { path, section }, or null for a name that is not here.
function helpPage(name, root) {
  if (!isHelpPage(name)) return null;
  const { file, section = '' } = HELP_PAGES[name];
  return { path: `${root}/${file}`, section };
}

// Where a prompt says that the address of a component is.
const componentsStep = (root) => `"${COMPONENTS_STEP}" in ${root}/${SETUP_PAGE}`;

module.exports = { HELP_PAGES, componentsStep, helpPage, isHelpPage };
