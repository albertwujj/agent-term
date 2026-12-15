// The prompt the terminal sends when a review cannot render because
// markdown-it-py is missing, and the user asks it to: the setup guide's own
// step for reviews (docs/setup.md, "Install the terminal"), for the one
// Python that matters, the python3 AgentTerm runs the renderer with (main.js,
// runReviewRender). That interpreter is named by its path, with the import
// that must work afterwards: the agent's shell can find another python3, or a
// virtualenv's, where an install changes nothing AgentTerm sees. How to
// install is left to the agent, which sees what the interpreter allows (pip,
// a user install, the system's package manager), on macOS and in WSL alike.
//
// Main builds the prompt from the interpreter it finds, so the renderer never
// puts its own text in front of the agent; the renderer shows it as the
// button's tooltip. This file stays free of Node modules, since the renderer
// bundles it too. test/review-python-dep.test.js keeps the package, the module
// and the setup step in step.
const REVIEW_PYTHON_PACKAGE = 'markdown-it-py';
const REVIEW_PYTHON_MODULE = 'markdown_it';

function reviewDepInstallPrompt(python) {
  return `Install ${REVIEW_PYTHON_PACKAGE} for ${python}, the Python AgentTerm renders reviews with, `
    + `so that \`${python} -c "import ${REVIEW_PYTHON_MODULE}"\` succeeds.`;
}

module.exports = { REVIEW_PYTHON_PACKAGE, REVIEW_PYTHON_MODULE, reviewDepInstallPrompt };
