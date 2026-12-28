# Plan, draft, and revise

A draft spec says “60 requests per minute.” **Per account or per device?** You may have settled that in the conversation, but a reviewer only has the spec.

Ask your agent to save the draft as a Markdown file. [Click the filename in the terminal](clicks.md) to open it. The [combined view](viewer.md#combined-view-and-full-view) keeps the latest draft beside the conversation.

## Ask about a passage

Select “60 requests per minute” and [ask your question](comment.md) right there. Your agent can check the code, clarify the limit in the spec and reply below the sentence.

[![A spec with the per-account limit clarified. The terminal shows why switching networks leaves 18 requests available.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/combined-view-question-7353edc2b615.webp)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/combined-view-question-7353edc2b615.webp)

The next paragraph raises another question. When a phone switches networks and starts a new session, does the count reset? Your agent can walk through the numbers in the terminal while you keep the spec open.

## Suggest a change in place

Sometimes it’s easier to show what you mean. Try typing “same account, still 18 left on 5G” over the sentence about reconnecting.

**Your edit is a suggestion.** Focus on the point you want to make. Your agent has the rest of the draft and your earlier discussion to work from. It can handle the wording and formatting when it updates the file.

Here’s one way the revised paragraph could read.

> Switching from Wi-Fi to 5G starts a new session. The request count stays with your account. If you’ve already used 42 of your 60 requests, you still have 18 left for that minute.

You can keep reading and mark other passages while the agent works. To suggest a new section, use Shift+Enter for a new line. The agent can turn rough notes into headings, paragraphs and lists.

[![An agent turns a few lines typed on the page into a heading and a list.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/doc-edit-loop.gif)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/doc-edit-loop.gif)

## Read it as a reviewer

Hover over a marked paragraph or table cell to see the exact words the agent changed.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/change-highlight-framed-78e94b782e20.svg"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/change-highlight-framed-78e94b782e20.svg" width="65%" alt="A revised paragraph with the changed words highlighted."></a>
</p>

Earlier threads collapse under each passage. Before you share the spec, try reading it in [full view](viewer.md#combined-view-and-full-view). Could a teammate who missed the conversation tell how many requests are left after switching networks?

You can [copy the whole document or a section](copy.md) into Word or Outlook with its formatting, into a chat as plain text, or into GitHub as Markdown.

[Quick start](../README.md#quick-start) includes [agent-threads](https://github.com/albertwujj/agent-threads), the guides your agent uses to handle document feedback. [Why the document and terminal share a window](https://yunxin.github.io/rethink-terminal/files-in-terminal/)
