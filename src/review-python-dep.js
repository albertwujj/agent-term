// The prompt the terminal sends when a review cannot render because
// markdown-it-py is missing, and the user asks it to: the setup guide's own
// step for reviews (docs/setup.md, "Install the terminal"), for the one
// Python that matters, the python3 AgentTerm runs the renderer with (main.js,
// runReviewRender). It reads as the setup requirement it is, not a fault:
// what reviews need and the task, with that interpreter named by its path,
// the one fact the agent cannot find for itself: its own shell
// can find another python3, or a virtualenv's, where an install changes
// nothing AgentTerm sees. The rest is the agent's: how to install (pip, a
// user install, the system's package manager), how to check, and whether to
// ask the user, on macOS and in WSL alike.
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
  return `AgentTerm uses this Python for reviews: \`${python}\`. Install ${REVIEW_PYTHON_PACKAGE} for it.`;
}

module.exports = { REVIEW_PYTHON_PACKAGE, REVIEW_PYTHON_MODULE, reviewDepInstallPrompt };
