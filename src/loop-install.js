// The prompt the terminal sends when a send finds no agent-threads runbook
// and the user asks it to: the setup guide's own step for agent-threads
// (docs/setup.md, "Add the local components") — the same clone, into
// ai/agent-threads, kept out of .gitignore — so the agent is asked for what the
// docs describe. The folder is named in full: "into ai/" reads as making ai/
// the clone itself, where the runbook lookup (ai/agent-threads/…) never finds
// it. The .gitignore rule carries its reason: given the rule alone, an agent
// ignored ai/ when asked, with nothing to object with. The address is the guide's
// to give (help-pages.js).
//
// agent-threads changes in step with AgentTerm, so setup clones both at the
// same stable pointer (stable/mac or stable/windows). A checkout on one asks
// for that pointer; one on main, the way AgentTerm is developed, asks for the
// plain clone, which is main. The main process reads the pointer
// (checkout-pointer.js) and the renderer shows the prompt main hands it; this
// file stays free of Node modules, since the renderer bundles it too.
// test/loop-install.test.js keeps the prompt and the setup step in step.
//
// `root` is the AgentTerm checkout, as the agent's shell has it.
const { componentsStep } = require('./help-pages');

function agentThreadsClonePrompt(root, pointer = null) {
  return 'Clone agent-threads into ai/agent-threads in this project, '
    + (pointer ? `on its ${pointer} branch, ` : '')
    + `from the address under ${componentsStep(root)}, `
    + 'and leave ai/ out of .gitignore so @ completion can find its docs.';
}

module.exports = { agentThreadsClonePrompt };
