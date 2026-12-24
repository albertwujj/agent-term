# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The commit that adds this entry: starts at the same moment get the shared runtime folder ready one at a time, and write only what differs (#31).

  By the agent, all of it:
  1. `npm test`.
  2. `npm run start` twice at the same moment, for several pairs, with one of the files that a start copies changed before some of them. Both windows open each time.
  3. The same on a first install, in a clone at a path that has not run AgentTerm. The second start says that it waits, one `npm ci` runs, and both windows open.

## stable/mac

No entries.
