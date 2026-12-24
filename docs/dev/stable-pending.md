# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `2630dd7`, scrolling after Give back (#18): the fix was tested on macOS, where the fault was the same.

  By the agent: `npm test`.

  With the user: ask Claude Code, in the window, for 70 numbered sentences of about 25 words. Once it is idle, take the terminal to the panel and press Give back. The first notch of the wheel scrolls the text, and scrolled up, each number is there once.

## stable/mac

No entries.
