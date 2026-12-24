# What the stable pointers wait for

What each `stable/` pointer's next moves wait for, under the rules in [development.md](development.md#record-what-a-pointer-waits-for).

## stable/windows

How the agents there work through this list and report is in [mac-windows-collab.md](mac-windows-collab.md).

- The commit that adds this entry: the panel says that a page was refreshed (#35), and a reply or a reworded comment in a document whose save fails stays on the page and is saved at the next try. The unsteady `markdown-reply-collapse.test.js` had a store that kept no drafts, so a poll dropped one when the test ran slowly; it keeps them now.

  By the agent, all of it: `npm test`, with several running at once; `node test/e2e/chrome-panel-refresh.mjs`.

- A question, which does not hold the pointer: can an extension read what the user selects in a Gerrit draft comment? Comments on web pages, sent to the agent from the panel, are to be built on it. The Gerrit the user is signed in to on that machine can answer it; the public one shows no drafts.

  With the user, who picks the change and agrees to the draft before it is saved:

  1. Save a draft of a few lines through Gerrit's API, as the user's agent does, and reload the page.
  2. The user selects part of a line in the draft, then text over several lines. An extension's script should get exactly that text, the rest of the draft, and where the selection is on the screen.
  3. The same with the draft open for editing, in its text box.
  4. Note whether selecting makes Gerrit do something of its own, such as open the draft for editing or show a button there.
  5. Delete the draft. It is never published.

  On the public server this worked for a published comment and for code: `chrome.dom.openOrClosedShadowRoot` finds the shadow roots, and `getSelection().getComposedRanges({ shadowRoots })` gives the range in them. Use a small extension of your own for it, not AgentTerm's.

  The report is public. Say what worked, Gerrit's version and the names of its page elements, and nothing else from that Gerrit: no address, project, code, comment text or person.

## stable/mac

No entries.
