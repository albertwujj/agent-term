# What a click does

Click a reference in terminal output to open it: in the window, your IDE, another application, or your browser.

## In terminal output

**In the window.** Markdown documents, reviews, images, audio, video, PDFs, and local pages open rendered. A document opens in the [combined view](viewer.md#combined-view-and-full-view), for commenting or editing, and a diff line or `file:line` on it opens it on the corresponding passage.

**Other applications.** Code references (`file:line`, symbols, or code-diff lines) jump to your [IDE](ide.md). Files the viewer cannot display and folders open through the OS, and an email address opens a new message in your mail app. These handoffs wait briefly so you can select for [comment](comment.md) instead; `Ctrl/Cmd`-click skips the pause.

**Web links.** A plain click or reopening a web link from the session opens your browser, with [the terminal beside the page](chrome-panel.md) if you use the Chrome panel; `Ctrl/Cmd`-click opens the page in the in-window web viewer instead.

## Inside viewers

**Markdown and reviews.** `Ctrl/Cmd`-click follows a link. A plain click on a link name in a markdown document prepares a comment or an edit instead, and in a review a comment.

To reopen a past document or link: `Ctrl/Cmd+Shift+U` lists your recent viewers. It can also find files that never appeared in the terminal ([open a viewer](viewer.md)).
