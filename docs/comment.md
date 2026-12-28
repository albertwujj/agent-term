# Comment on the agent's output

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/comment-brainstorm-a2fc500f1c2c.webp"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/comment-brainstorm-a2fc500f1c2c.webp" alt="select a claim in the agent's brainstorm and ask, right on the output"></a>
<br><strong>Select anything on screen and comment</strong>
</p>

Select the passage, then write your note: precise feedback, with the exact text quoted. Commenting works across **terminal output, markdown documents, and curated reviews**: your note goes to the agent tied to the passage or code line you are responding to, without copying it into the prompt yourself. With the terminal [in Chrome's side panel](chrome-panel.md), you can comment on the web page beside it too.

[![the sent message carries the quoted selection, and the agent acts on it](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/comment-sent-brainstorm.png)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/comment-sent-brainstorm.png)

## Choose what to comment on

The best way to get familiar is to try it. In the terminal, a double-click selects a word and a triple-click a line. In a document or a review, a click on a word sets the comment on its block, or in a table on its cell, and a click on a review's code sets it on that line. Drag-select when you need exactly the words you mean; a drag takes whole words, so a loose one is enough. Then type your note. For a passage farther back, search with `Ctrl/Cmd+F`.

## Edit the text

You can edit a [rendered plan](plan.md) directly, and in a [review](review.md) its commit message and the markdown files it changes, as they now read. The page's own text changes a word or punctuation mark at a time: erasing strikes it whole, and erasing struck-through text brings it back. A click between two words inserts a new word there, a click on the punctuation after a word inserts one before it, and a click just after the last character of a paragraph or a table cell adds one at its end; a click on an empty cell fills it in. A click on your own unsent change picks it up again. The agent takes the edit as your intent; a note, if you attach one, makes the intent clearer, and in a table every cell you change takes a note of its own.

## Send now, or collect and send

Send a note at once, or move on to the next passage without sending: the notes and edits accumulate and go in the next send, and you can revise them until then.

## Useful details

To comment on a terminal link that opens upon click, drag-select its text ([what a click does](clicks.md)).

If a CLI's full-screen display prevents selection, hold `Shift` while selecting ([how a CLI draws](dev/cli-rendering.md)).
