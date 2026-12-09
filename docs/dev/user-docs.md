# Writing the user docs

The pages under `docs/`, outside `docs/dev/`, are for someone deciding whether to try something, and for the moment they first use it. They are not a manual. The app shows the rest while it is being used.

## What goes in

Write what a reader is glad to know before using the app, and would not find out quickly by using it:

- What can be done, named so the reader knows what to look for. For example, "copy takes the section under the heading you clicked".
- Which way of working is the main one, and what else the reader can switch to. Lead with the main one.
- A key the app never shows on screen, such as Shift+Enter for a new line while editing. Name it once, in the sentence about what it does.

## What stays out

Leave out what a reader learns by trying, and what they already expect:

- The app's own words: button labels, hints, messages, lists of keys, and step-by-step walks through a dialog. The app shows them when they matter. A quoted label is a sign the sentence should go.
- What any similar app does, or what a reader would assume. For example: Esc backs out, the newest row is first, a diff shows old lines above new ones, wide tables scroll sideways, images zoom, a web link opens in the browser.
- Finer behaviour that shows up in use, such as which view opens first or what is remembered for next time.
- A description of what an image shows. Images may show the app; the text doesn't repeat them.

When unsure, leave it out. The reader will find it on screen, and a page that collects details stops being read.

## How to write it

- Use plain, ordinary sentences, the way you would say it to someone. If the plain way takes a few more words, use them. Keep the page short by leaving details out, not by packing sentences.
- Say what happens, not what doesn't. "Read the answer without leaving it" makes the reader work out what happens from what doesn't; "see the agent's changes and replies right there" says it.
- Say one thing per sentence. A sentence that needs a colon, a semicolon and a parenthesis to hold together should be split, or trimmed.
- Choose the specific word. A review shows "the code" the agent wants you to look at, not "the files".

## Headings and names

- A heading says what its section holds. "Find and open a file" works; "Open something" and "Find your way around" don't tell the reader what is there.
- Name a feature by what it does, not by how it looks in one layout. "Combined view" stays true in a window too narrow for three columns; "three columns" doesn't.

## When a feature changes

Edit the sentence that names it. Adding a paragraph for each refinement is how a page grows past reading. If only the app's look or wording changed, the doc usually needs nothing.

## The test for a sentence

Keep a sentence if a reader who has never opened the app would want to know it beforehand, and would not have picked it up in their first minutes of using it.
