# Take your terminal into Chrome

[![A pull request on the left and the AgentTerm terminal in Chrome’s side panel on the right. The author selects a reviewer’s question and asks the agent to check for a test.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/chrome-pull-request-ead3b59177fb.webp)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/chrome-pull-request-ead3b59177fb.webp)

Chrome’s **side panel** is a column next to the web page. After you [add the AgentTerm extension](#add-the-extension-to-chrome), open its panel in one Chrome window and leave it open while you work. Use your usual Chrome profile so you stay signed in.

**Start in AgentTerm.** Click a web link in any session. The page opens in that Chrome window and your terminal moves into the panel. If the page is already open in another Chrome window, its tab moves over unless it’s [pinned](https://support.google.com/chrome/answer/2391819?co=GENIE.Platform%3DDesktop&hl=en).

**Start in Chrome.** In a tab that has no session yet, such as a link you opened from a chat, start Claude Code or Codex with the page link already in the first prompt, or continue a session you have open in AgentTerm. The tab then stays with that session.

**Several tabs can share one AgentTerm session.** Like the session’s [Dock tile or taskbar button](sessions.md#switch-to-the-right-running-session), the Chrome tab group gets its label from the first thing you ask.

When you **close the AgentTerm window**, you choose whether to close its tabs too. If you leave the session idle, AgentTerm [hides the window](sessions.md) and closes its tabs unless one contains text you haven’t sent.

## Comment on the page

Select text on the page and type a question. **Your question goes to your agent.** AgentTerm includes the quote, the surrounding text and the page URL.

You can collect questions as you read and send them together, including [questions about terminal output](comment.md).

## See what your agent posted

The pull request can refresh automatically when your agent posts a comment. Add this to your review instructions.

> After you post a comment or save a draft, print `Page updated: <url>` on its own line. Replace `<url>` with the full URL of the pull request.

If you’ve started a reply on the page, AgentTerm skips the refresh.

## Add the extension to Chrome

AgentTerm comes with an optional extension for Google Chrome. You can keep another browser as your default.

**Site access.** When you add the extension, Chrome gives it [permission to read and change every site you visit](../SECURITY.md#what-agentterm-touches) without asking. The extension can also see the addresses of your open tabs and group them. If Chrome syncs your tabs to other devices, the groups and their names go along.

Page comments and automatic refresh need site access. You can turn it off in Chrome’s extension settings and still use the terminal.

Start AgentTerm to create the extension folder. Then load the extension once per Chrome profile.

1. Open `chrome://extensions` and turn on **Developer mode**. Leave it on.
2. Click **Load unpacked** and choose the folder for your system.
   - **macOS** — Press `Cmd+Shift+G` and paste `~/Library/Application Support/agent-term/chrome-panel/extension`.
   - **Windows** — Paste `%APPDATA%\agent-term\chrome-panel\extension` in the folder name field.

To open the panel, click AgentTerm in Chrome’s Extensions menu. The default shortcut is `Cmd+Shift+Y` on macOS or `Ctrl+Shift+Y` on Windows.

To disable Chrome integration, add `"chromePanel": false` to `~/.agent-term/config.json`. On Windows, this file is in your WSL home folder.
