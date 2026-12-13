Read [CLAUDE.md](./CLAUDE.md) as well: it describes the repo, holds its other rules, and points to the docs that carry the build, test and launch commands.

## Design rules

These hold for every contributor and every agent, on macOS and Windows alike.

- Nothing supports older AgentTerm or older agent-threads. Code, tests, the agent-threads guide and the user docs are written as if every host, kit and checkout is current: no fallback branches, and no notes about older clones or transition states. A note about an older setup goes in `docs/dev/`, and only when it is needed and not obvious. A difference between the review and markdown surfaces is not an older case, and is still stated.
- When what an agent does and what AgentTerm shows fall out of step, AgentTerm closes the gap from what it can observe: the journal, the terminal, the store. The agent-threads guide gets no ordering rule for the agent, and no sentence granting the freedom either; facts only the agent knows still belong there. Derive such state from current facts rather than toggling it on events.
- Typed but unsent work survives whatever would drop it, such as a change of view, a reload or a close: it is kept as a draft in its surface's store (`src/thread-drafts.js`), not guarded by a block or a warning. Block or warn only where keeping it cannot work.
- Size the UI in terminal cells and shares of the screen, not in pixel counts tuned to one display. Users run larger text sizes, so even a large monitor can be small in logical points; give small screens a defined layout (1280×720, a laptop at a larger text size, Windows at 125–150% scaling) and test a layout at a range of sizes.
- Claude Code is supported in its default inline renderer, not its fullscreen one ([docs/dev/cli-rendering.md](docs/dev/cli-rendering.md)). Justify a fix against the inline renderer; an issue that shows only in fullscreen is out of scope.
