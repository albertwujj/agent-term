# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

The agents there cannot push: they report in GitHub issues, as [development.md](development.md#record-what-a-pointer-waits-for) sets out.

- `dbd100c` and `16df0c1`, the Chrome panel ([chrome-panel.md](chrome-panel.md)), on for whoever has Chrome, with the changes it made to every window: a new dependency, the terminal's selection code in a module of its own, every web link through one route, and a plain web address joined where a CLI broke it over rows.

  **The window**, by the agent:
  1. The docs' setup in a fresh clone of `main`, and the docs' update of a clone at `stable/windows`, each until the window opens: the start command installs a new set of Windows dependencies.
  2. `npm test`, and `click-vs-comment`, `diff-row-click`, `md-sentence-selection`, `wrapped-path-line` and `search-select-comment`.
  3. In the real app, a selection copied and commented on, and a web link clicked. With Claude Code in a window narrow enough to break it, a long address pasted into its prompt (#5): one underline over its rows, and a click on the first and on the last opens the whole of it.
  4. With Chrome the default browser and the extension not loaded, a web link opens in Chrome at once, and the window then has a notice with the page that sets the panel up. Closed, it is not there after a link in a new window either; without that, it is. Deleting `offer-closed` and `extension-seen` in `%APPDATA%\agent-term\chrome-panel` starts this over.

  **The panel**, by the agent, before Chrome is involved. Each needs the one before:
  1. The window's log has `[panel] ready`, and no `[panel]` or `[foreground]` line that reports a failure.
  2. `%APPDATA%\agent-term\chrome-panel` has `extension\`, `host.js`, `host.bat` and `windows\<pid>.json`, and the default value of `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.agentterm.panel` is a JSON file whose `path` is that `host.bat`.
  3. `host.bat`, started through `cmd.exe` with pipes for stdin and stdout, answers `{"type":"list"}`, framed as in `src/panel/wire.js`, with a `windows` message that has this window in it.

  **With the user**, one step at a time: the agent says what to do and what should happen, and waits to hear what did. The extension is loaded as [the user's page](../chrome-panel.md#add-the-extension-to-chrome) says, to the letter, since that page is what every user follows; `extension-seen` is there right after. Then, with Claude Code running and a Gerrit change open:
  1. `Ctrl+Shift+Y` opens the panel with the terminal in it. Typing, copy and paste work, at the display scaling the user has.
  2. Before a session is started, the panel's title is the project's folder (#6). After the first prompt it is the prompt.
  3. Ten times to the panel and back, some while the agent is answering: no line is lost or repeated.
  4. **Give back** brings AgentTerm to the front (#7). Closing the panel, and quitting Chrome, return the terminal and bring nothing forward.
  5. A link clicked in the panel opens beside it, and a second click, or a link to a file of that change, goes to the same tab.
  6. A link clicked in the AgentTerm window with the panel open moves the terminal over and brings Chrome to the front (#7). So does one in a document.
  7. A long address pasted into Claude Code's prompt in the panel opens whole from each of its rows (#5).
  8. A selection commented on in the panel reaches the agent.
  9. After an edit under `src/chrome-panel/`, `Ctrl+Shift+N` with the panel open: the new window replaces the extension's files, though Chrome and the helper are using them.

## stable/mac

No entries.
