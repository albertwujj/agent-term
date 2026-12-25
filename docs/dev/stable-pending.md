# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- A comment on a web page quotes the page as one on terminal output quotes that: only the line the selection is in, with nothing of the lines around it. By the agent, in a Chrome of its own with an agent CLI in the panel:

  1. `npm test`.
  2. A comment on part of a line of a page reaches the CLI with that line alone, and one on a selection over several lines with those lines.
  3. One that waits, is opened again from the panel's bar and is sent by itself still has the page's title and address.

## stable/mac

No entries.
