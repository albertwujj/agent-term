# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `c52a8af`, fixes for #8 to #11, found while checking the Chrome panel ([chrome-panel.md](chrome-panel.md)). The code is the same on both platforms, but ConPTY prints the screen again at a change of width by itself, which macOS does not.

  By the agent:
  1. `npm test` and `cli-exit-picker`.
  2. With the extension never seen and another browser than Chrome the default, a web link opens in that browser at once, and the window then has a notice with the page that sets the panel up. Closed, it is not there after a link in a new window either; without that, it is. Move `extension-seen` out of `%APPDATA%\agent-term\chrome-panel` to try this, and put it back after.

  With the user, one step at a time, the panel open:
  1. Claude Code counts from 1001 to 1060, a number on each line. After ten trips to the panel and back, each number is in the scrollback once (#10).
  2. In a shell with no CLI, `yes OK | head -40`. After ten trips there are still 40 lines of it: none is taken for a copy.
  3. In a new window, its session picker up, the terminal is taken in the panel and `claude` started there. **Give back** shows the session, without the picker (#11).

## stable/mac

No entries.
