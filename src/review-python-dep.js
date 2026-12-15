// The prompt the terminal sends when a review cannot render because
// markdown-it-py is missing, and the user asks it to: the setup guide's own
// step for reviews (docs/setup.md, "Install the terminal"), for the one
// Python that matters, the python3 AgentTerm runs the renderer with (main.js,
// runReviewRender). It reads as the setup requirement it is, not a fault:
// what is required and not installed first, then the interpreter, named
// twice: where AgentTerm takes it from (a login
// bash's PATH, on macOS and in WSL alike) and the path it resolves to. The
// agent cannot find either for itself, since its own shell can find another
// python3, or a virtualenv's, where an install changes nothing AgentTerm
// sees: on a Mac whose zsh puts Homebrew first, a login bash still finds the
// system's. "Bash" and not "login shell", which there would mean zsh. The
// rest is the agent's: how to install (pip, a user install, the system's
// package manager), how to check, and whether to ask the user.
//
// Main builds the prompt from the interpreter it finds, so the renderer never
// puts its own text in front of the agent; the renderer shows it as the
// button's tooltip. This file stays free of Node modules, since the renderer
// bundles it too. test/review-python-dep.test.js keeps the package, the module
// and the setup step in step.
const REVIEW_PYTHON_PACKAGE = 'markdown-it-py';
const REVIEW_PYTHON_MODULE = 'markdown_it';

function reviewDepInstallPrompt(python) {
  // The path in backticks, so the period after it is not read as its end.
  return `${REVIEW_PYTHON_PACKAGE} is required for AgentTerm reviews and is not installed. `
    + `AgentTerm renders them with \`python3\` from a login bash's PATH: \`${python}\`. `
    + `Install ${REVIEW_PYTHON_PACKAGE} for it.`;
}

module.exports = { REVIEW_PYTHON_PACKAGE, REVIEW_PYTHON_MODULE, reviewDepInstallPrompt };
