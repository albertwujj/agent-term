# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- Left of the checks at 3f5095d ([the report](https://github.com/albertwujj/agent-term/issues/56)). The user decides whether `stable/windows` waits for them:

  1. By the agent, where Codex reaches its service: with Codex in the panel, started from AgentTerm's start line, a press on a document's path brings the window forward with the document and the terminal beside it. A long address in a code block of Codex's, and one in its prose: each row of it is underlined from any other, and a press on the last row opens the whole address.
  2. A shell with no CLI loses one line after `seq 200` when a document opens at 100% scaling. That is #55, older than these commits.

- A comment sent from the window while its terminal is in Chrome brings the terminal back, and keys pressed in the window meanwhile do not reach the CLI ([chrome-panel.md](chrome-panel.md#what-else-the-text-is)). By the agent, with a Chrome profile of its own:

  1. `npm test`, and from `test/e2e/` `to-prompt-newline.mjs`, `job-report-held.mjs` and `md-terminal-thread.mjs`, and where a Chrome is there for it `chrome-panel-send.mjs`, which needs no home folder of its own.
  2. On Windows, with Claude Code in the panel and a document open in the window: a comment on it, sent, is submitted, the terminal is back beside the document, no line is there twice, and the keyboard stays with the document. The same with **To prompt**: the message is in the prompt, not sent, and what is typed next goes after it. The same for a comment on a review.
  3. A comment left waiting on the document leaves the terminal in Chrome.
  4. With the terminal in Chrome, keys typed in the window right after it left, and after coming back to the window from another app, are not in the prompt.

- #54 and #55 are ConPTY's, which a Mac does not have. By the agent: a recording of each, as the one for #15 (`test/fixtures/conpty-resize.json`: the output and the changes of size, in their order, from the start of the shell or the CLI), attached to its issue. Text of the agent's own making only, since the issues are public.

## stable/mac

No entries.
