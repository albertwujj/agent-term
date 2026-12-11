# Plan, draft, and revise

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/doc-edit-loop.gif"><img src="assets/doc-edit-loop.gif" alt="the plan loop: type raw lines into the rendered doc, send, and the agent shapes them into a heading and list"></a>
<br><strong>Docs: what you propose and what the agent changes</strong>
</p>

Ask your agent to write a plan or draft to a markdown file, then click its name, and the doc opens rendered in the viewer above the prompt ([what a click does](clicks.md)). The viewer turns markdown into a place you write English. A doc opens rendered and shows both your proposals and how the agent applies them: you [comment on any passage](comment.md) or edit the rendered text directly, and the agent processes and polishes. You write in the preview, never touching raw markdown or switching edit/preview modes, and the agent maintains the source.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/viewer-window.png"><img src="assets/viewer-window.png" alt="AgentTerm window with an illustrated two-page document, an agent reply beside the revised heading, and the terminal conversation below"></a>
<br><strong>Work on a document right in the terminal.</strong>
</p>

Click anywhere, and the bottom bar hints at the actions available there.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/md-bar-guide.png"><img src="assets/md-bar-guide.png" width="340" alt="the viewer's bottom bar after a click on a link: type to comment · ⌘click follows, and the copy button reading ⧉ paragraph"></a>
</p>

In the [full view](viewer.md#combined-view-and-full-view) it reads as a book: two pages side by side, short lines. Pages turn rather than scroll.

English is where the real planning happens: much of a design is settled in words before any code. A plan converges here the way code does: commented, revised in place, settled before anything is final.

**The same loop is a drafting aid in its own right.** An essay, notes, research, a post: the working directory organizes your context.

Editing supports new sections and blocks: Shift+Enter starts a new line on the rendered page, and the agent formats what you typed into headings, paragraphs and bullets.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/change-highlight-framed-78e94b782e20.svg"><img src="assets/change-highlight-framed-78e94b782e20.svg" width="65%" alt="a long changed paragraph: a bar in the margin marks the block, and hovering shows the exact words that changed"></a>
</p>

You can also track what the agent changed. A bar in the margin marks each block it edited, and in a table an outline marks the cells. Hover one and the exact words show.

When a draft is ready to go out, one button copies the whole or any section, as plain text for Teams or email, or as markdown for GitHub ([copy a doc into a message](copy.md)).

Plans and document feedback use [agent-threads](https://github.com/albertwujj/agent-threads), included in the [recommended setup](setup.md#recommended-setup).

Read [Why documents, code and images open right in the agent’s terminal window](https://yunxin.github.io/rethink-terminal/files-in-terminal/) for the design choices behind this workflow.
