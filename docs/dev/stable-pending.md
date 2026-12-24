# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `93023f2`, wrapped lines of a shell when its terminal gets wider (#15): the fix was tested on macOS, against the recording in that issue.
- `868cd9a`, what follows when AgentTerm's code changes ([auto-hide.md](auto-hide.md#when-agentterms-code-changes)), the session picker in the Chrome panel ([chrome-panel.md](chrome-panel.md)), and a copy of the last screen that some trips to the panel left in the scrollback. On Windows, git is asked about the checkout through WSL, and a window that opens for the panel is put behind Chrome in another way than on macOS.

  By the agent: `npm test`, and `node test/e2e/unhide-older-code.mjs` and `node test/e2e/cli-exit-picker.mjs`, one after the other.

  With the user, one step at a time. Steps 5 to 7 need a commit: make one in the test clone that adds a comment to a file in `src`, do not push it, and take it out at the end (`git reset --hard origin/main`).
  1. In a shell with no CLI, in the window: `for i in $(seq 101 140); do echo "job $i waits in the queue for a worker to take it, and there is no worker free to do so at this moment ok"; done`. Make the window narrow, then wide again. Lines 101 to 140 are all there, once each. The same with a trip to the panel and back.
  2. Ask Claude Code, in the window, for 70 numbered sentences of about 25 words, with a blank line after each. Once it is idle, take the terminal to the panel and back five times. Scrolled up, each number is there once.
  3. With Claude Code in the panel, press Ctrl+C twice. The picker opens in the panel, with the ended session in it. Pick that session: it resumes in the panel.
  4. With a session open in a second window, leave the CLI in the panel and pick the other session. The panel shows it, and Chrome stays in front.
  5. With an idle Claude Code session in the panel, make the commit, then send it a short prompt. Once it has answered, a notice in the panel says that the code changed. Press its button: the session resumes in the panel, and Chrome stays in front.
  6. Make another such commit, then leave the CLI in the panel. The panel shows the picker of a new window, and the old window closes.
  7. In a window without the panel: a commit made while its session is idle is told in the window after the next answer. After an edit that is not committed, nothing is told, and leaving the CLI opens the picker in the same window.

## stable/mac

No entries.
