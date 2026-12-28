# Smart copy

A plan the agent wrote, a passage of its output, or an image often ends up in another app: a Word document, a Teams post, an email, a reply on GitHub. AgentTerm copies each in the form its destination needs, so nothing needs to be retyped or cleaned up on the other side.

## Copy a document

The copy button at the right of the viewer's bottom bar copies the document you have open. Your comments and unsent edits stay behind, whichever copy you take.

**Formatted text, for Word, Outlook or Teams.** A rich editor receives the document as it reads in the viewer: headings, bold and italic, lists with their numbering, code, tables, and clickable links. Images are left out.

**Message text, for a plain paste.** A chat, or a paste as plain text into a rich editor, receives the document as a message, with each paragraph on one line and the headings left out.

**Copy takes what you have clicked.** With nothing clicked, the whole document. With a heading clicked, the section under it. With a paragraph, a list, or a code block clicked, that block. With text selected, the selection, formatting included.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/copy-states-c6393cc225fe.png"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/copy-states-c6393cc225fe.png" width="117" alt="the copy button's four states: ⧉ document with nothing clicked, ⧉ section with a heading clicked, ⧉ paragraph with a paragraph clicked, and ✓ md after a markdown copy"></a>
</p>

**Markdown, for GitHub or Reddit.** `Ctrl/Cmd`-click the button to copy the markdown source. For a selected image, this copies the image's markdown reference.

## Copy from the terminal

`Ctrl/Cmd+C` on a selection copies it as message text, the terminal's padding removed, so text pasted into an email or a chat needs little or no fixing. On Windows, `Enter` on a selection copies it the same way. `Ctrl/Cmd+Shift+C` copies the selection as a plain terminal would.

On Windows, right-click the prompt at the top of the window to copy the session's initial prompt in full.

## Copy an image

An image open in the viewer, or one selected in a document, copies as a picture at full size, ready to paste into a chat, an email or another app.
