# Open a viewer

Open Markdown documents and code reviews in the terminal window. The viewer also supports PDFs, images, audio, video, and local web pages.

## Find and open a file

Clicking what the agent prints is the usual way in ([what a click does](clicks.md)). `Ctrl/Cmd+Shift+U` opens one without a click: a list of what you opened and what the session has shown, filtered as you type. `Enter` right away brings back a viewer you hid, or, with one on the screen, goes to the one before it.

Typing also reaches past the session: type a name and nearby files are searched as well, the repo's first, so a file the session never showed can still be opened.

## Combined view and full view

The combined view is the main view for working on a document. The document scrolls in the middle of three columns, with earlier terminal output on the left and the live terminal on the right. On a small screen, or at a large text size, the terminal is only on the right, or under the document.

You can suggest changes in place, by commenting or by writing on the document, and see the agent's changes and replies right there. The terminal stays faint while you read, and comes back when you point at it or type in it. When the agent talks to you there about one of your comments, what it says stays clear until you click or type in the document again. Your comments on the document and on the terminal go to the agent together.

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/combined-view-question-eaf5ffd53226.png"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/combined-view-question-eaf5ffd53226.png" alt="the combined view: a plan in the middle, where a comment's thread says the agent's answer is in the terminal; on the right, after anchor:12, the agent's question about that comment at full contrast, with the rest of the terminal and the scrollback on the left faint"></a>

You can also switch to the full view, which shows more of the document on one screen: two pages side by side that you turn instead of scroll, or one page in a narrow window. A table or an image can also open on its own and fill the window. You can comment on and edit a table one cell at a time, as in a spreadsheet.

A curated review lets you move between the agent's explanation and the code it wants you to look at. It has both views too.

You can comment on documents, reviews and terminal output in the same way ([commenting](comment.md)). See [planning](plan.md) for writing in a document and [the curated review](review.md) for reviewing the agent's changes.

## Copy from the viewer

You can [copy a whole Markdown document, a single section, or an image](copy.md) into another app.

## Links and unsent work

Links behave differently in documents, reviews, and ordinary web pages; [what a click does](clicks.md#inside-viewers) covers where they take you.

A comment, reply or edit you have not sent stays with its document or review when you open something else or close the app, and is there when you open it again. Leaving the document for the terminal keeps it too, and the terminal shows a reminder of it until it is sent.

## Hide or switch views

`Ctrl/Cmd+Shift+O` hides the viewer and shows it again. `Ctrl/Cmd+Shift+I` has the viewer share the window with the terminal, and pressed again there it switches to the full view.

Clicking the bar at the window's bottom edge does the same. A click hides the viewer, and a click with `Ctrl/Cmd` held has it share the window with the terminal. Hover over the bar and its right end names what each click does.

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/viewer-bar-hint-8fca2a552cbd.png"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/viewer-bar-hint-8fca2a552cbd.png" width="684" alt="the pointing hand over the bar at the bottom of the combined view, the bar lit, and at its right end: Click: terminal only · ⌘-click: split view, beside the copy button and the two columns button"></a>
