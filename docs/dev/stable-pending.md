# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

By the agent, without the user:

- **Tests with Windows' own Electron take no keyboard and no taskbar button** (#101), with your changes as they are on `main` now: `chrome-panel-views.mjs` and `chrome-panel-follow.mjs`, looked at as before.
- In WSL, `npm test`, `md-copy.mjs` (#102) and `review-gutter-select.mjs`, which changed as well. If `pty-follows-grid.mjs` stops at its start again, report what its page shows and logs at that moment.
- The Chrome guide's instructions for opening the panel can go with the changes above. `npm run test:docs` passed.

## stable/mac

- The Chrome guide's instructions for opening the panel await the other agent's next promotion. `npm run test:docs` passed.
