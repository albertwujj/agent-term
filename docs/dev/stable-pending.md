# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **The restart on new code just restarts**, and says beforehand what ends with it ([auto-hide.md](auto-hide.md#when-agentterms-code-changes)). It waits for nothing any more, and there is no **Cancel**. By the agent, on Windows itself with the real Claude Code in WSL: start it with `--permission-mode default`, make a commit on a checkout of your own that changes `src`, and press the restart while the agent is at work. The notice names the option and says what is lost; the session resumes in a new window with its conversation. Go to another app before that window is up, and the app keeps the keyboard. Exit that Claude, or one started the same way, and pick it in the picker: it says that the option is left out. One started as `claude` alone has no such sentence in either place. A hidden session picked after such a commit comes back as it is, with the notice, where it used to restart. The tests are `npm test`, `restart-on-current-code.mjs`, `unhide-older-code.mjs`, `cli-exit-picker.mjs` and `resume-by-id.mjs`.
- **To prompt with Codex** adds no empty line before the comment when its prompt is empty, and does add one when something is typed there (`promptHoldsInput` in `src/prompt-completion.js`, which lost what the old restart needed of it).

## stable/mac

No entries.
