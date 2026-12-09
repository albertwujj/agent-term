# Open a viewer

The viewer band sits above the prompt and shows what you are working on: the agent's markdown docs and its reviews ([edit](plan.md) and [comment](comment.md)), plus images, video, audio, PDFs, and local pages. It is part of the terminal, so it expands and hides on its own.

You can copy an open image to paste into chat, email, or other apps.

## Open something

Clicking what the agent prints is the usual way in ([what a click does](clicks.md)). `Ctrl/Cmd+Shift+U` opens one without a click: a list of what you opened and what the session has shown, filtered as you type.

Typing also reaches past the session: type a name and nearby files are searched as well, the repo's first, so a file the session never showed can still be opened.

## Find your way around

Markdown opens as a rendered document, with two pages side by side that turn rather than scroll. To read, comment on and edit one passage with the terminal in reach, the document also opens as three columns that fill the window: the document in the middle, in one column that scrolls, on the paragraph you pick, the live terminal on one side of it, and what has scrolled out of the terminal on the other where the screen has room. The terminal's sides stay faint while you read and come back when you point at them or type there, or when the agent asks you something in the terminal. A question to the agent is typed and its answer read without leaving the passage; `Ctrl/Cmd+Shift+O` moves the keyboard between the two, and the terminal there is searched, its links opened and its output commented on as when it has the window to itself, with what you have written on the terminal and in the document going to the agent in one send. The three columns and the terminal alone are one step apart: leaving them shows the terminal, the document comes back in them, and documents keep opening there until you return to the two pages. An embedded table can open alone at the window's full width, with the terminal still live under it, and an embedded image can open alone, filling the window; closing either leaves you in the three columns, at that table or image. Each of these views leaves the session's pinned prompt and colour in sight above it. Images support zoom and panning. Tables fit the available width, keep their headers visible, and scroll sideways when needed. A table takes comments and edits cell by cell, as a spreadsheet does, on the page or alone in the window: a note and the agent's answer to it stay at the cell they are about, however long the table, and what you have not sent yet is there in either view. A curated review has its own navigation for moving among the agent's explanation and the files it wants you to inspect, and opens in the same three columns, where each change reads as one column, its old lines over its new ones, with what you have written on the review and on the terminal going to the agent in one send.

Both support the [shared commenting workflow](comment.md), alongside commenting on terminal output. See [planning](plan.md) for writing in rendered markdown and [the curated review](review.md) for reviewing the agent's changes.

## Links and unsent work

Links behave differently in documents, reviews, and ordinary web pages; [what a click does](clicks.md#inside-viewers) covers where they take you.

In markdown, if you have a comment, reply or edit waiting to send, following a file link is blocked until you send or discard it; then follow the link again. Leaving the document for the terminal keeps what is waiting, and the terminal shows a reminder of it until it is sent. Web links leave the markdown document open while you visit the browser.

## Hide or resize

`Ctrl/Cmd+Shift+O` hides the band and shows it again; `Ctrl/Cmd+Shift+I` switches between its two sizes.

Clicking the bar at the band's bottom edge resizes it too. Hover over the bar and its right end names what each click does.

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/viewer-bar-hint.png"><img src="assets/viewer-bar-hint.png" width="599" alt="the pointing hand over the viewer's bottom bar at the split size, the bar lit, and at its right end: Click: full size · ⌘-click: roll up, beside the copy button and the close button"></a>
