# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A session hidden and unused for long closes**, after 12 hours of the input clock ([auto-hide.md](auto-hide.md#cost)). By the agent, without the user: on Windows itself with the real Claude Code in WSL, hide a session in a userData folder of your own, set `minutes` in its `input-clock.json` 720 further, and within a minute or so the session closes, its processes in WSL gone too. Picked in the picker, it resumes with its conversation and says why it was closed. The tests are `npm test`, `hidden-closes.mjs`, `auto-hide.mjs` and `resume-by-id.mjs`.

## stable/mac

No entries.
