# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## Both pointers

What comes out the same on either platform, and is checked once.

No entries.

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- **A window on older dependencies leaves the newer ones** (#131): AgentTerm starts from a clone at this commit with `npm run start`, and `windows-dev-bootstrap.test.js` passes with Windows' own Node.

## stable/mac

No entries.
