# Keep the terminal beside a web page

Your terminal can sit in Chrome's side panel, next to the page you are discussing with your agent: a code review, an issue, or the site you are building. It is your own Chrome, so you are already signed in. The page keeps most of the width, and the terminal is a narrow column for the conversation.

With the panel open, a web link you click in AgentTerm opens in that Chrome window, whichever browser is your default, and the terminal moves beside it. A page you already have open, such as a pull request or a Gerrit change, is shown again as you left it, with what you were writing there. If it is in another Chrome window, its tab moves over. You can select terminal output in the panel and [comment on it](comment.md), as you do in the window, and notes you have not sent yet go along when the terminal moves. A document or a review you click in the panel opens in the AgentTerm window, which comes to the front with the terminal beside it.

The panel is beside every tab of its Chrome window, and in one window at a time: open it in another, and it closes in the first. So it works well to keep one Chrome window for the pages you discuss with your agents, and a second one for everything else, at full width. You are signed in to the same sites in both.

With several sessions, the panel follows the tab you are on. Go to a page, and the session you are discussing it in is beside it. A page belongs to the session where you clicked its link, or to the one you choose beside it, and the session stays with the tab as you follow links from there.

The session itself runs in AgentTerm, and you can close its window while you work in Chrome. Choose the session in the [picker](sessions.md) and Chrome comes forward, on the page you had it beside. The terminal goes back to AgentTerm when you close the panel or click the session's name at its top.

## Comment on the page

Select text on the page and you can comment on it to your agent, as you do on terminal output. The agent gets your comment with the words you selected, the line they are in, and the page's address. In a code review, that can be a line of the change, a colleague's comment, or a draft your agent saved for you. The comment goes only to your agent: nothing is posted on the site, and the site does not see what you write.

A comment you do not send at once waits with those on terminal output, and they go together. All this is there while the terminal is in the panel. With the panel closed, nothing appears on your pages.

A few pages have no text to select this way, such as Google Docs and PDF files.

## See what your agent posted

When your agent comments on the review beside it, the page can refresh by itself so you see the comment. Your agent has to say that it changed the page. Add this to the instructions it reads for that work, such as your guide for posting review comments:

> After you change a web page I may have open, such as posting a comment or a draft comment on a review, print `Page updated: <url>` on a line of its own, with the page's full address.

A page where you have written something and not sent it is left for you to refresh. While you are writing a comment to your agent on a page, its refresh waits.

## Add the extension to Chrome

This takes Google Chrome, which does not have to be your default browser. AgentTerm comes with the extension, and Chrome loads it from a folder on your computer. You do this once for each Chrome profile:

1. Open `chrome://extensions` and turn on **Developer mode**. It has to stay on.
2. Click **Load unpacked** and choose this folder:
   - macOS: `~/Library/Application Support/agent-term/chrome-panel/extension`. Press `Cmd+Shift+G` in the file dialog to paste it.
   - Windows: `%APPDATA%\agent-term\chrome-panel\extension`. Paste it as the folder's name in the file dialog.
3. Open any page and press `Cmd+Shift+Y` on macOS or `Ctrl+Shift+Y` on Windows.

Chrome lets only you open a side panel, so AgentTerm cannot do it for you. Leave the panel open after that, and links find it.

The extension updates along with AgentTerm. It can see the addresses of your open tabs, which is how it finds a page you already have open.

Adding it gives it access to read and change every site you visit, and Chrome does not ask you about that. It uses the access to let you comment on a page, to refresh one your agent changed, after a check that you are not in the middle of writing there, and to see whether a page is light or dark, which the panel then matches. What you write in the page stays in it. If you turn the access off under the extension's **Details** in Chrome, everything else in the panel works; you cannot comment on pages then, and you refresh them yourself.

To leave Chrome alone altogether, add `"chromePanel": false` to `~/.agent-term/config.json`. On Windows that file is in your WSL home.
