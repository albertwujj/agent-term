# The terminal in Chrome's side panel

An AgentTerm window's terminal can move into a side panel of Chrome, beside a page in your own profile with its logins, and back. The shell and the session stay with the AgentTerm window, and the panel is its screen and keyboard. The window is the root of its tabs: they are with it only while it is in sight, and [can close with it](#a-window-and-its-tabs). [The user's page](../chrome-panel.md) says what it is for and how the extension is loaded.

It is on for whoever has Chrome, and mentioned to who has not (`src/panel/offer.js`), unless `"chromePanel": false` is in `~/.agent-term/config.json`. It does what the terminal does in the window: scrollback, copy and paste, images too, links, paths and thread references, select and comment, and search. Sessions are picked in AgentTerm. On top of that, the page beside it can be commented on.

AgentTerm writes the extension's folder and registers its helper at each start, so a relaunch brings the extension along with the app: a panel takes the new code the next time it opens, or, if it is open, the next time it looks for a window. A change to the manifest or the background script needs the extension loaded again, which closes the panel; the panel says so and has the button for it. A panel opened after such an update has the new page in the old extension, without a permission the page may count on, so it runs nothing but that button (`src/chrome-panel/start.js`). End-to-end tests run with the panel off (`test/e2e/electron.mjs`), so that they register nothing with your Chrome; those for the panel bring a profile of their own.

## Links

Every web page that leaves the app goes one way (`openWebPage` in `src/main.js`), whether its link was in the terminal, a document or a page in the viewer. It opens beside the panel, in the tab that already has the page, or in a new one. A tab of another Chrome window is moved over, which keeps what is being written in it, unless it is pinned (`openLink` in `src/chrome-panel/panel.js`). A review or an issue counts as one page (`src/panel/page-match.js`: Gerrit, GitHub, GitLab), so a link to a file of a change goes to the change's tab, and a link to the change itself shows the tab as it was left.

- **In the panel**, the extension opens it (`src/chrome-panel/surface.js`).
- **In the AgentTerm window**, a panel opens it, and the terminal goes there. With several Chrome profiles there can be more than one: it is the panel that had this terminal last, or else the one whose Chrome window was used last. With no panel open, the default browser gets the link. A panel opened within two minutes shows the terminal the link was clicked in if that browser is Chrome, or else offers it first. The window then says that the link could have opened beside it: that this takes Chrome, how to add the extension if it was never seen, or else that the panel is closed. It says each once in a window, until it is closed in one.

The extension has the `tabs` permission for this: it reads the addresses of the open tabs.

## What else the text is

A path, a line of code, a symbol or a thread reference in the panel does what it does in the window, because the window does it: it has the same text, the session's folders and the viewers. The panel asks it what is under a pointer at rest, to underline it, and passes a click on (`src/panel/spot.js` says where, by the row's place from the end and its text). So a new kind of target in `renderer.js` works in the panel as it is.

What opens in the window's own viewers is read there: the window comes forward and has its terminal back, beside the document, and the panel offers to take it again (`goOnHere` in `renderer.js`). The terminal goes once the view is up, so the CLI answers one change of width. A choice between several files brings the window forward for it, and the terminal follows if one is chosen. What goes to the IDE or the system leaves the window where it is, and what the window has to say about it is said in the panel too.

What the user sends from the window brings the terminal back to it: a comment on a document or a review, sent or put in the prompt, since they go on there (`pasteAgentPing` in `main.js`). It comes once the CLI has drawn the message (`onceDrawn`): for a change of width before that, it clears the screen and prints only its last rows, the message among them, and the rows this pushed off are lost. After a Send the document keeps the keyboard, and after **To prompt** the terminal has it. A comment that waits changes nothing. While the terminal is away it is inert in the window, so no key pressed there reaches the CLI unseen.

An image pasted in the panel goes to the window, which saves it and types its path, as for one pasted there. Search is the window's own code (`src/search.js`), over the panel's copy of the text.

## One Chrome window

The panel is in one Chrome window at a time, so all links have one place to go, and the user can keep a window for it. Chrome would allow one in each window. A panel that opens asks for another (`src/chrome-panel/one-panel.js`), which says whose terminal it shows and which session each tab was with, and closes once the terminal is in the new one. If the page in front of the new one is another session's, that session is shown, and the old panel closes after two seconds. Sessions that waited in the old panel go back to their windows, and come again with their pages. An extension sees only its own Chrome profile, so this holds within one.

## The session of the page in front

The panel stays when the tab changes, and it shows the session the tab in front is with. A tab that is with none shows no terminal: it says so, and has the ways to one. So the terminal in sight, the tab's group and what a comment goes to are always the same session's.

When a tab comes to the front, and stays there a moment, the panel asks every AgentTerm window about its address, and each answers for its own session (`src/panel/pages.js`). `src/panel/whose-page.js` picks from the answers:

- **A page is a session's own** if its link was clicked there, if the user chose that session beside it, or if they typed in the session beside it while its address was in the conversation. Of several, the one it was made the own of last has it.
- **Any other page** goes with its tab, whatever the tab goes to next, and a link that leads on into a new tab takes the session along, as does the address a clicked link led to. While it is open, the panel remembers which session each tab was with, at each page, so the way back brings that one. A link in another app, such as a chat, is not from the page in front, though Chrome says so: Chrome comes to the front with that one (`src/panel/opened-from.js`).
- **A tab of no session** has the ways to one: a new session ([below](#a-session-started-on-the-page)), or an open one: any window in sight with an AI CLI running (`toHave`), first those whose conversation names the page, then the one shown last, then by use. A window at its picker or in its shell is AgentTerm's alone, as is one with a CLI that AgentTerm does not know, such as an agent on another machine over `ssh`. An empty tab has all this too. Whatever is taken up there, the tab is with it from then on. **Sessions** has the same list for a tab that is with one. It is short on purpose: a session that is hidden or closed is found in AgentTerm's picker, and a second form of that, narrow, would have to be kept up beside it.

What a tab of no session does not show stays as it was: the session shown last is still in Chrome under it, with what was typed, and its window does not come and go as the user passes from tab to tab. A tab whose session was given back to AgentTerm says that, and has **Take back**.

The pages are kept by the session's id, in `chrome-panel/pages/` in AgentTerm's app data, so they go along when the session resumes in another window.

The session that was shown stays in Chrome when the panel goes to another (`parked` in `server.js`). Its window keeps the panel's grid and goes on reading the output, and has the comments and the picker it had. So the way back is a new copy, with no change of width for the CLI to answer: some 30 ms after the wait, measured on 2026-12-23 with two Claude Code sessions. The helper holds a connection to each of these windows, which is also how a session that is not shown can open a link or have a page refreshed. For hiding idle windows it counts as any window that is not in use ([auto-hide.md](auto-hide.md)).

## A window and its tabs

A session's AgentTerm window is the root of its tabs: a tab is with a session only while that window is in sight.

- **The user closes the window:** a dialog asks whether its tabs close too or stay (`closeItsTabs` in `main.js`), as they may be out of sight there. It names them and says which have text that is not sent; Enter closes them, and **Go to tab** leaves all as it is and shows one with such text, or else the one in front last. Where the terminal is makes no difference. With no panel open nothing could close them, so they stay, and nothing is asked.
- **The window is hidden for being idle** ([auto-hide.md](auto-hide.md)): they close without a question, as the user is not there to answer it. One with text not sent keeps the window, since nothing can keep that text. Use of the page beside the terminal, or coming to a tab, is use of the window.
- **The last of its tabs is closed**, or taken out of the group: the terminal goes back to the window, which stays where it is (`letGoWithoutTabs` in `panel.js`).

A pinned tab never closes (`src/chrome-panel/close-tabs.js`), nor does the Chrome window with the panel. On a tab that stayed, which is out of the group and with no session, **Reopen** brings the window back behind Chrome, and the terminal into the panel. If the window is brought back in AgentTerm, its terminal stays there until it is taken.

Whether a tab has text not sent takes a look into the page, as before a refresh ([below](#pages-the-agent-changed)). One on a site the user keeps the extension out of may have some, and is said so. A site that asks before it is left does so here too: Chrome shows that tab, the others close, and the window does not wait for the answer. If the user stays, the tab is with no session.

## A session's tabs in a group

The tabs of a session in the panel's Chrome window are in a Chrome tab group, named as the session's taskbar button is, by the user's first words with paths and addresses cut short, in the one of Chrome's eight colors nearest to the session's own. One tab alone is in one too, an empty one as well: the name tells whose it is before it is gone to, and does not come and go with a second tab. A link opens next to the tabs of its session, so its tab need not move into the group.

The groups follow from which session each tab is with (above), and are looked at again after each change (`src/chrome-panel/tab-groups.js`; what goes where is in `src/panel/group-plan.js`). What differs from how they were left, the user did:

- **A tab put in a group** goes with that session from then on, and its page is the session's own. **One taken out** is with no session any more, also on the pages that are the session's own, until the user has it there again. The tabs are only read as put there once Chrome lets them be moved again, since a tab on its way passes over groups.
- **A group given another name** is the user's: the session's tabs go on joining it, and it is never renamed or taken apart.
- **Groups the user made**, and pinned tabs, are left alone, and no group is ever folded.

Chrome saves every group as soon as it is made, shows it in the bookmarks bar, and syncs it if it syncs tabs. Taking a group apart deletes that copy. A group whose window closes, or that is open when Chrome quits, stays saved, and no extension can see it there. So a group is taken apart when its window is hidden, or its session has been in no window for a minute, which a session that goes on in a new window is not. The tabs that are left stay. Those that Chrome opens again at its start are known by their names, as their numbers change (`chrome.storage.local`). Measured with Chrome 159 on 2026-12-27.

A panel that opens knows by the groups which session each tab in them is with. It keeps no other record of that.

## A session started on the page

A tab of no session, such as a pull request opened from a chat, names a folder and has a button for each of Claude Code and Codex. One press starts a session there, with the page's address and title in its first prompt (`src/page-launch.js`), or with nothing in it where the tab has no web page. **Sessions** has the same buttons for every tab. An open session comes as it is, with nothing of the page typed in it.

- **The folder** is the shell's own if no CLI runs in the window used last, at its picker or in the shell, and otherwise the one a session was used in last (`pageStartFolder` in `main.js`). It is a menu where the windows in sight are in several, those with only a shell included (`startFolders` in `page-launch.js`). For any other, `cd` there in AgentTerm. A link clicked in such a shell opens its page without the terminal, with that folder chosen.
- **The window** is the one whose shell is in that folder, if the shell is free: at its prompt, with nothing typed there (`shellIsFree` in `main.js`). A program AgentTerm does not know may run in what it takes for a shell, and must not get the line that starts a CLI. Otherwise the session has a window of its own.
- **The tab is with the window from the press on**, and with its session once that has a number, at the first prompt. Its group comes then as well, since the name and the color do. When the CLI is left, the window has its terminal back, at the picker. The panel has its list then, with **Resume** for that session first, on Enter as in the picker, for as long as the session is the first in that picker too (`whoseLeft` in `whose-page.js`).
- **A session that runs already** has no button for the page: **Comment to agent** on the page's title sends it the title and the address.

What the first prompt is depends on the CLI:

- **Claude Code** has the text in its prompt, where the user goes on with what they want. This is `--prefill`, which `claude --help` does not list. It drops spaces at the end of the text, so the address comes before the title and what is typed next cannot run into it.
- **Codex** can only be sent a first prompt, so the text also asks it to wait.
- **The title is someone else's text.** It is typed at a shell and read by an agent, so what could end the quoted string, act as a key or name a file is taken out of it, in AgentTerm and not in the extension. What it says is left as it is: in Claude Code the user sees it before it is sent, and Codex has it at once.

The window, which opens behind Chrome if it is a new one, asks for a panel as for a link clicked in it (`startOnPage` in `main.js`), so the page is the session's own, and it starts the CLI once the panel has the terminal, so that it draws at the panel's width. If no panel takes it within eight seconds, the CLI starts in the window. The page's title stands in for the session's name until the user has asked something, which then names it (`src/session-identity.js`). The page's address and title are in the sessions log, where the picker's search has them.

## Picked in a picker

A session is brought back where its terminal is. If a panel has it, shown or waiting, Chrome comes forward with the session, on the tab it was with that was in front last, or else one with a page of its own (`comeForward` in `server.js`, `showSession` in `panel.js`). Its window stays as it is, and is not closed for newer code, which the panel tells of itself. If the panel does not answer, the window comes forward, as for a session that was given back, was hidden or never left. The picker's window closes, as for any session found in another window.

## Its tabs in the window

The user can also come to the window of a session whose terminal is in Chrome, by its Dock tile, its taskbar button or the keyboard. The window lists the session's tabs there, by icon, title and site, the one in front last first. That one is selected whenever the user comes to the window, whatever was before, and Enter goes to it. Tabs of one title have their paths instead of the site (`tabRows` in `cover.js`). The panel tells the window which there are (`tellTabs` in `panel.js`), and draws the icons itself, so the window loads nothing from a site. It says which are light ones (`src/panel/pale-icon.js`): with Chrome in dark mode GitHub has a white one, and such an icon is on a dark tile, the others on a light one.

The window never goes to Chrome by itself. With one tab it did, half a second after the switch, and was taken out again on 2026-12-30. Where the window or Chrome is in full screen, macOS slides to the window and at once back, and the user lost track of where they were. The slide also takes most of the half second: macOS gives the focus some 380 ms before it says that the space has changed.

`Ctrl/Cmd+Shift+U` in the panel brings the window forward with its list of files. The list starts on the document open in the window, on the screen there or hidden, since in Chrome the user is not looking at it. A file that is picked is read there, with the terminal beside it, as for a link. With nothing picked, Chrome comes back.

## Pages the agent changed

An agent that has changed a web page prints `Page updated: <url>` on a line of its own, and the tab that has the page is loaded again where it is. The agent learns the line from the user's own guide; [the user's page](../chrome-panel.md) has the sentence for it. It says what happened and names no command, so it reads as text anywhere else, and AgentTerm needs to know nothing of the site.

The window reads the line from its terminal's rows (`src/page-updates.js`), where a link broken over rows is whole again. A CLI draws its screen again all the time, and the same line drawn again is not news: `src/sightings.js` tells the two apart, for this and for a review link printed again. As with those, it counts only in output that answers a turn of the user's, so a conversation reprinted on resume refreshes nothing, and it is read once the output rests. The panel that had this terminal last is told, whether the terminal is there or was given back.

The panel finds the tab in its own Chrome window (`src/chrome-panel/refresh.js`). Loading a page loses text that is being written in it, so it first looks for some (`typing.js`), by what the user typed since the page loaded and is still in its box. A page with some is left to the user, and a row over the terminal says that it was updated; the browser's own refresh does the rest. A page that was loaded again is said in passing, by its title from before. The look takes access to the site. The manifest asks for every site, and Chrome gives an unpacked extension that without a question, when it is added and when a newer manifest is loaded (tried in Chrome 159), so the user's page has to say it. A user can take the access away in Chrome: then the panel says so, once for each time it is taken, with a press that asks Chrome for it back.

## Comments on the page

While the panel shows a terminal, the page in front has a button by the text that is selected in it, and a comment written there is one of the terminal's: it waits with those on the output, goes where the terminal goes, and is sent in the one message (`writeElsewhere` in `src/terminal-comments.js`). A site must not notice, nor lose a key of its own, when the panel is not used, so the panel puts the script for it into a page (`src/chrome-panel/page.js`, from `page-comments.js`) only once it has a terminal and the page is in front, and all of it ends with the connection between the two: at **Give back**, at a change of session, when the tab is taken from its session, and when the panel closes. A tab of no session never has it.

- **The box** is a frame with the extension's own page (`box.js`) in a closed tree over the site's, in the top layer. The site's scripts see neither the text nor the keys, and its shortcuts do not act on them (Gerrit's `c` starts a comment of its own). The frame tells the panel each change straight, so the text is kept if the page goes. It is `credentialless`, or a page that isolates itself by COEP would refuse it. That takes Chrome 137, which the manifest asks for.
- **What is selected** is read through every shadow tree, closed ones too (`page-text.js`); Gerrit's diff and comments are in dozens. The rest of its line is read in the order the page shows it, without what cannot be selected, such as line numbers. A site's own text box counts as well, so a saved draft that is open for editing can be commented on.
- **What the agent gets** has the page's title, its address and the passage, each line behind a bar (`src/page-comment.js`). The passage is quoted by the same code as one of terminal output: the lines it is on, cropped where they are long, or a long selection by itself. The text is the site's, and could be written to look like the user's; the bar says which is which, since no line of a page can start without one. A shell at its prompt would run what it is sent, so the main process refuses to send it such a message (`whyNotSent`).
- **A mark** on the passage stays while the comment waits and the page is not loaded again. Without it, the comment is opened with its passage quoted, in the panel or in the window.
- **A refresh** of a page that is being commented on waits until the box is closed.

Google Docs draws its text, and Chrome's PDF viewer and its own pages let no extension in, so there is no button there.

## Light or dark

The panel is light beside a light page and dark beside a dark one. A script in the page in front (`src/chrome-panel/ground.js`) reads the ground under 49 points of what the page shows, and tells the panel which it is, again when the page or the system switches. What a page declares would not do: Gerrit's `color-scheme` is the same in both of its themes. A page has its say a moment after it loaded, since one that builds itself can be white until then, and the panel stays as it was meanwhile. Tried on 2026-12-24 with twelve public sites, in Chrome's light and dark setting: right for all of them.

A page Chrome lets no extension into goes by Chrome's own setting, as does every page while the access is taken away.

The panel has one set of colours, the dark ones, and is turned over as a whole by a filter (`theme.js`), with the values the terminal has beside a document. So whatever is added to it, the window's own parts too, needs no light colours. The button and the box on the page are not in the panel, and have both looks.

## How it works

`src/panel/` is AgentTerm's side and `src/chrome-panel/` the extension. Chrome starts a helper (`host.js`, native messaging) for each open panel, which connects to the local sockets (`server.js`) of all open windows. The window's own terminal goes on reading all the output, on the panel's grid, and the panel is a copy of it fed the same output (`page.js`). A click on the session's name at the panel's top (**Give back**, under the pointer) returns the terminal and brings its window forward. When the panel closes or Chrome quits, the helper ends, and the window has its terminal back where it is, without coming forward.

While the panel has the terminal, the window says so in the terminal's place, with [its tabs](#its-tabs-in-the-window), each the way to it, and **Take back** (`cover.js`): at home, below a band over a part of the window, and on the side the terminal has beside or under a page (`away` in `src/terminal-dock.js`). A page beside it stays where it is. Where a view leaves no room for that, the session's bar says it, which every view leaves in sight, with **Go to tab** for the one in front last. The cover looks for itself whether its words are in sight, so a new view needs nothing for this. **Go to tab** does what picking the session in a picker does, and leaves the terminal where it is.

The panel changes the grid's width and never its height. Claude Code answers a change of width by printing its last screen again, which leaves the old copy in the scrollback. Every change of the grid's width goes through `src/regrid.js`, the window's own and a view's too, and `src/repaint.js` finds that copy by its text and removes it, never leaving less of a text than there was before the change, since output that repeats itself looks like a copy too. A tool's command and output, which Claude Code cuts to a few rows of each width, may differ between the two copies, and the old one may end inside them; such a gap counts only where one of the copies has the `…` of a cut. The copy is looked for once the print is whole, which Claude Code and ConPTY show with the cursor: part of a screen may be like some other text. Each print leaves one old copy, so a find ends the search until the next print: lines that come after it may repeat earlier ones, as a log's do, and are not a copy. On Windows ConPTY prints the screen as well, 40 to 100 ms before the CLI and from another row, so what was removed for one print is put back when the next begins, and looked for again. Where both are there by the first look, both old copies go in it. Measured on 2026-12-21 with Claude Code 2.1.354 (Haiku), between 165 and 45 columns: about 45 repeated lines for each round trip without it, none in ten round trips with it, five of them while it was answering.

Claude Code breaks its lines itself, so what it printed for the panel stays that narrow, and some 200 rows of it take the place of the wide ones. The rows of the wider terminal are kept meanwhile and put back when it has that width again, in the scrollback and only where it says the same: what was said in between, and the screen, are as the CLI printed them. Measured on 2026-12-28 with Claude Code 2.1.358 (Haiku) and a reply of 50 paragraphs, 165 to 42 to 165 columns: 25 of them stayed narrow without it, none with it. Claude Code draws a wide table as a grid and a narrow one as a list, `Name: cell` for each cell, so a row of a grid is read as the list says it (`src/drawn-tables.js`) and the two are known to be one. Where the CLI's print begins inside a row of a table, that row is there twice while the terminal is narrow: a row of a grid is not cut. A table first said while it was narrow may stay a list, or part of one, above the grid.

The helper is registered for this extension's ID alone, and a window's socket takes a token from a file only the user can read, since whoever connects can type into the shell.

A panel taller than the window shows the rows above the terminal's own drawn from its buffer, as beside a document. `surface.js` takes the pointer over both kinds of row and works on cells of the buffer, so links, a selection and a comment do not depend on which kind a row is.

The comments are the window's own code (`src/terminal-comments.js`), and so is what a right-click does (`src/right-click.js`): each side tells it where a row is, how output is held and how a message is sent. Those not sent are where the terminal is. They go to the panel with the copy, one being written among them as one that waits; the panel tells the window what it has at each change, so a panel that is closed or crashes loses none. The window tells the panel in turn what waits in the document or the review it has open, so the bars of both count all, and a Send from either takes all in one message ([md-editing-design.md](maintainer/md-editing-design.md#what-waits-is-the-same-in-every-bar-2026-12-27)). One from the panel leaves the terminal there; its text goes through the window's page, which adds what waits in the view. A passage is on other rows at another width, and a CLI breaks its lines elsewhere, so a comment goes with its passage's text and what is around it, and is put on that again (`src/terminal-passage.js`). One whose passage is not found is kept, without a mark, and its composer quotes the passage.

What stands in front of the terminal between sessions is the window's own code too (`src/session-front.js`): the bands of a resume, and the notice that AgentTerm's code changed. It is where the terminal is, and goes along with it. The picker and the strip that starts a CLI are drawn in the window only, which has the terminal while no CLI runs. When a session resumed there goes on in another window, because that has it or takes the old one's place on new code, the panel goes to that window, which stays behind Chrome, right in front of the one it was in. Use of the panel is use of its window.

A serialized terminal has no link addresses, so they go with the copy (`links.js`). Neither system lets an app put itself in front of the one in use. On macOS the helper brings Chrome forward; on Windows AgentTerm, in front at the click, lets Chrome come forward, and takes the front back at **Give back** (`win-foreground.js`).

`test/e2e/chrome-panel.mjs`, `chrome-panel-links.mjs`, `chrome-panel-refresh.mjs`, `chrome-panel-text.mjs`, `chrome-panel-comments.mjs`, `chrome-panel-page-comments.mjs`, `chrome-panel-picker.mjs`, `chrome-panel-list.mjs` and `send-all.mjs` run the app, the helper and the extension with the installed Chrome, on a profile of its own. They run without windows, so Chrome coming to the front is not covered, and they open the panel's page as a tab, but for eight that use Chrome's real side panel: `chrome-panel-surface.mjs`, taller than the terminal, `chrome-panel-tab.mjs`, `chrome-panel-follow.mjs`, `chrome-panel-start.mjs` and `chrome-panel-groups.mjs`, over several tabs and with two sessions, `chrome-panel-one.mjs`, in two Chrome windows, `chrome-panel-page-comments.mjs`, and `chrome-panel-theme.mjs`. None of them covers Windows; what it still has to show is in [stable-pending.md](stable-pending.md).
