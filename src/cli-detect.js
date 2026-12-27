// Which AI CLI a shell command starts, and the picker's reading of the text
// in its input as a launch. One table serves main (the line the user
// submits to the shell) and the picker (the text being typed), so the two
// never disagree about what counts as a launch.

// First match wins; "gh copilot" is checked before bare "copilot" so the
// longer form takes precedence.
const CLI_PATTERNS = [
  { name: 'copilot', re: /^gh\s+copilot(?:\s|$)/i },
  { name: 'claude',  re: /^claude(?:\s|$)/i },
  { name: 'codex',   re: /^codex(?:\s|$)/i },
  { name: 'copilot', re: /^copilot(?:\s|$)/i },
  { name: 'agent',   re: /^agent(?:\s|$)/i },
  { name: 'agent',   re: /^cursor-agent(?:\s|$)/i },
];

// The names the picker completes a typed prefix to.
const KNOWN_CLIS = ['claude', 'codex', 'copilot', 'agent'];

function detectCli(cmd) {
  const trimmed = String(cmd || '').trim();
  for (const p of CLI_PATTERNS) {
    if (p.re.test(trimmed)) return p.name;
  }
  return null;
}

// The picker's reading of its input as a launch. The first word names the
// CLI, exactly or as a unique prefix ("cl" is claude); whatever follows is
// carried as options. An invocation the patterns know in full ("gh
// copilot") is a launch as typed. Null means the text is a shell command.
//
//   cli      the CLI's name
//   command  the launch line handed to main ("claude --resume")
//   typed    the characters the user typed of the name, for the bold prefix
//            in the row ('' when the name was not completed)
//   args     the options after the name, '' when there are none
function parseLaunch(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  const space = trimmed.search(/\s/);
  const head = space < 0 ? trimmed : trimmed.slice(0, space);
  const args = space < 0 ? '' : trimmed.slice(space + 1).trim();
  const lower = head.toLowerCase();
  let cli = null;
  if (KNOWN_CLIS.includes(lower)) {
    cli = lower;
  } else {
    const matches = KNOWN_CLIS.filter(c => c.startsWith(lower));
    if (matches.length === 1) cli = matches[0];
  }
  if (cli) return { cli, command: args ? `${cli} ${args}` : cli, typed: head, args };
  const known = detectCli(trimmed);
  if (known) return { cli: known, command: trimmed, typed: '', args: '' };
  return null;
}

// The options a launch line names, for the user to know that a resume leaves them
// out: AgentTerm resumes a conversation by its id alone. Repeating them would take a
// table of every CLI's options, to tell them from their values and the prompt. Names
// only, as a value can be long or private. Which conversation to open is not one,
// nor is what AgentTerm adds itself (ai-title.js, page-launch.js).
const NOT_THE_USERS = new Set(['--resume', '--continue', '--session-id', '--fork-session', '--last', '--all', '--no-alt-screen', '--prefill']);
function launchOptions(line) {
  const cli = detectCli(line);
  if (!cli) return [];
  const [own] = String(line).replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'quoted').split(/[;&|<>]|\s--\s/);
  const names = own.split(/\s+/).map((word) => (word.match(/^(?:--[a-z][\w-]*|-[a-z])/i) || [])[0]);
  return [...new Set(names)].filter((name) => name && !NOT_THE_USERS.has(name)
    && !(cli === 'claude' && (name === '-r' || name === '-c')));
}
// The sentence that says so, after another; '' where there are none.
function leftOutNote(options) {
  return options && options.length ? ` The options it was started with (${options.join(', ')}) are not used again.` : '';
}

// Whether a running process's command line is the CLI a launch named: the
// name appears in it, as the program or the script a runtime was handed
// ("node /usr/lib/node_modules/@openai/codex/bin/codex.js"). Cursor's `agent`
// runs from its cursor-agent install. Loose on purpose, and only ever asked of
// the one process holding the terminal after that launch: it tells the CLI
// from whatever else the shell ran there (`sleep`, an editor), not from the
// world.
const CLI_PROCESS_NAMES = { agent: ['agent', 'cursor'] };
function commandRunsCli(commandLine, cli) {
  const line = String(commandLine || '').toLowerCase();
  if (!line.trim() || !cli) return false;
  return (CLI_PROCESS_NAMES[cli] || [String(cli).toLowerCase()]).some((name) => line.includes(name));
}

module.exports = { CLI_PATTERNS, KNOWN_CLIS, detectCli, parseLaunch, launchOptions, leftOutNote, commandRunsCli };
