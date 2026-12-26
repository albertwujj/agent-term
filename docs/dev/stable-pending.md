# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Left of the checks at 3f5095d ([the report](https://github.com/albertwujj/agent-term/issues/56)), to which `stable/windows` was moved without it, as the user decided. By the agent, where Codex reaches its service: with Codex in the panel, started from AgentTerm's start line, a press on a document's path brings the window forward with the document and the terminal beside it. A long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address. Where Codex does not reach it, the report says so, and this stays.

- A comment sent from the window while its terminal is in Chrome brings the terminal back, and keys pressed in the window meanwhile do not reach the CLI ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). By the agent, with a Chrome profile of its own:

  1. `npm test`, and from `test/e2e/` `to-prompt-newline.mjs`, `job-report-held.mjs` and `md-terminal-thread.mjs`, and where a Chrome is there for it `chrome-panel-send.mjs`, which needs no home folder of its own.
  2. On Windows, with Claude Code in the panel and a document open in the window: a comment on it, sent, is submitted, the terminal is back beside the document, every line of a list of 45 above it is there once (#57), and the keyboard stays with the document. The same with **To prompt**: the message is in the prompt, not sent, and what is typed next goes after it. The same for a comment on a review.
  3. A comment left waiting on the document leaves the terminal in Chrome.
  4. With the terminal in Chrome, keys typed in the window right after it left, and after coming back to the window from another app, are not in the prompt.

- Files on a Windows drive (`/mnt/c/...` in WSL) go by the drive's own name, since Windows refuses them through `\\wsl.localhost` (`src/wsl-unc.js`, #59). By the agent, with a project on such a drive:

  1. `npm test`.
  2. A comment on a document there is kept as a draft and sent, and an image in the document shows.
  3. A review there opens, shows its comment, and sends it, and the agent is told a path that WSL has.
  4. The same three in a project in the distro's own file system.

## stable/mac

No entries.
