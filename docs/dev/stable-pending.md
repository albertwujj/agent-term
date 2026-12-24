# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `da7d449`, comments in the Chrome panel ([chrome-panel.md](chrome-panel.md)): several can wait there, by the window's own code, and those not sent go along when the terminal moves. They are found again by their text after the screen is printed for the new width, which on Windows ConPTY does as well.

  By the agent: `npm test`.

  With the user, one step at a time, in Claude Code with an answer of some 20 lines on the screen:
  1. In the window, comment on two passages and send neither; leave the second in its box. Open the panel, and press **Load it** if it asks. Both wait there, marked on the same words.
  2. In the panel, open one from the count in the bar and change it, comment on a third passage, and close the panel without sending. The window has all three, as they were left, on the same words.
  3. Open the panel again and press **Send** in the bar. Claude Code gets one message with all three.

## stable/mac

No entries.
