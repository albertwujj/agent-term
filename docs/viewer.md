# Open a viewer

The viewer band sits above the prompt and shows what you are working on: the agent's markdown docs and its reviews ([edit](plan.md) and [comment](comment.md)), plus images, video, audio, PDFs, and local pages. It is part of the terminal, so it expands and hides on its own.

You can copy an open image to paste into chat, email, or other apps.

## Open something

Clicking what the agent prints is the usual way in ([what a click does](clicks.md)). `Ctrl/Cmd+Shift+U` opens one without a click: a list of what you opened and what the session has shown, filtered as you type.

Typing also reaches past the session: type a name and nearby files are searched as well, the repo's first, so a file the session never showed can still be opened.

## Find your way around

A markdown document opens rendered, as two pages side by side that you turn instead of scroll.

To work on one passage, open the document in three columns. The document scrolls in the middle, with the live terminal on one side and the terminal's scrollback on the other. You can ask the agent about the passage and read the answer without leaving it. The terminal stays faint while you read, and comes back when you point at it or type in it, or when the agent asks you something. Your comments on the document and on the terminal go to the agent together. Once you switch to three columns, documents keep opening that way until you go back to two pages.

A table or an image can also open on its own and fill the window. Wide tables scroll sideways and keep their headers in sight. You can comment on and edit a table one cell at a time, as in a spreadsheet, and each note stays with its cell. Images can be zoomed and panned.

A curated review lets you move between the agent's explanation and the files it wants you to look at. It opens in three columns too, where each change reads top to bottom, old lines above new ones.

You can comment on documents, reviews and terminal output in the same way ([commenting](comment.md)). See [planning](plan.md) for writing in a document and [the curated review](review.md) for reviewing the agent's changes.

## Links and unsent work

Links behave differently in documents, reviews, and ordinary web pages; [what a click does](clicks.md#inside-viewers) covers where they take you.

In markdown, if you have a comment, reply or edit waiting to send, following a file link is blocked until you send or discard it; then follow the link again. Leaving the document for the terminal keeps what is waiting, and the terminal shows a reminder of it until it is sent. Web links leave the markdown document open while you visit the browser.

## Hide or resize

`Ctrl/Cmd+Shift+O` hides the band and shows it again; `Ctrl/Cmd+Shift+I` switches between its two sizes.

Clicking the bar at the band's bottom edge resizes it too. Hover over the bar and its right end names what each click does.

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/viewer-bar-hint.png"><img src="assets/viewer-bar-hint.png" width="599" alt="the pointing hand over the viewer's bottom bar at the split size, the bar lit, and at its right end: Click: full size · ⌘-click: roll up, beside the copy button and the close button"></a>
