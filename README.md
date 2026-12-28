<a name="agentterm-a-terminal-built-for-coding-agents"></a>
<a name="agentterm-a-super-terminal-for-coding-agents"></a>
<a name="agentterm-a-super-terminal-for-you-and-your-coding-agents"></a>
<a name="agentterm-a-super-terminal-for-you-and-your-agents"></a>
<a name="agentterm-a-greatly-expanded-terminal-for-you-and-your-agents"></a>
<a name="agentterm-a-portal-to-ai"></a>
<a name="agentterm-your-portal-to-ai"></a>

# AgentTerm

AgentTerm is both a full terminal and a versatile desktop app. Designed for focus, it keeps your conversation with Claude Code, Codex or another CLI agent right there beside what you’re working on.

Open a design spec and it comes to your terminal. Click a web link and your terminal follows you into Chrome. Comment on any text you select to discuss it with your agent. In a Markdown document, you can also type a few rough words over any passage to show your agent what to change and how.

Each active session has its own window and a Dock tile or taskbar button for quick switching. The built-in picker lets you return to a background session or resume one you’ve stopped.

[Quick start](#quick-start) · [Sessions](#find-a-session-by-prompt-or-title) · [Terminal comments](#comment-on-terminal-output) · [Documents](#suggest-edits-in-any-markdown-document) · [Code reviews](#review-your-agents-changes) · [Chrome](#your-terminal-follows-you-into-chrome) · [Demo](#demo)

<a name="combined-view"></a>

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/combined-view-question-7353edc2b615.webp"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/combined-view-question-7353edc2b615.webp" width="1480" alt="A design spec with a revised request limit and an inline reply. A second comment asks whether reconnecting resets the count. The answer stays bright in the terminal while the earlier output fades."></a>

*The terminal fades while you read the spec, but the agent’s new answer lights up.*

## Quick start

AgentTerm runs from source on **macOS** and **Windows (WSL)**.

On your phone? [Watch the 47-second demo](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-demo-e15f93a91bc1.gif) or [star this repo](https://github.com/albertwujj/agent-term) to try it later at your desk.

### Ask your agent

Send this prompt from the folder where you run your agent, or follow the [manual setup](#manual-setup).

```text
Check for Git, Python 3 and Node.js LTS in the project shell.
On Windows, use WSL and check for Node.js LTS on Windows too.
Use stable/mac on macOS or stable/windows in WSL for both repos.
Clone https://github.com/albertwujj/agent-term to ~/agent-term.
Clone https://github.com/albertwujj/agent-threads to
ai/agent-threads in this project.
On macOS, run npm ci in ~/agent-term.
Run npm --prefix ~/agent-term run start from this project.

If either repo is already in its target folder, reuse it.
```

<a name="try-it-with-a-spec"></a>

**Try it with a spec.** Start `claude` or `codex` in the session picker. Describe a change you’re considering. Ask the agent to draft a short spec in a new Markdown file and print the filename. Click it in the terminal to open the spec. Select a sentence and ask “Can you add an example here?”

<a name="whats-added-so-far"></a>

## Work with your agents

<a name="one-os-window-per-session"></a>
<a name="each-agent-session-has-its-own-os-window-and-identity"></a>
<a name="each-agent-has-its-own-os-window-and-identity"></a>
<a name="each-agent-gets-its-own-os-window-and-identity"></a>
<a name="find-a-session-by-what-you-asked"></a>

### Find a session by prompt or title

Press `Cmd+Shift+N` on macOS or `Ctrl+Shift+N` on Windows to open a new window with the [session picker](docs/sessions.md#start-or-resume-a-session). Start another agent or type a few letters to search your prompts and the session titles your agents generate. For example, `rat` matches “rate limits.” Select a match to bring a running session forward or resume a past one.

Each session has its own **Dock tile on macOS** or **taskbar button on Windows**. Look for the session’s color and the first few letters of your prompt. A bar shows when the agent is working.

<p align="center">
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/hero-session-resume-7203e443ab10.webp" width="405" alt="The session picker finds prompts and titles containing the word fix."></a>
<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-switching.gif" width="405" alt="Switching between sessions using colored Dock tiles on macOS and taskbar buttons on Windows."></a>
</p>

To focus on one session at a time, you can maximize its window or give it its own desktop.

Closing a window leaves its agent running in the background. When you’re done for now, exit the CLI to return to the picker. You can still resume the session later.

[Resume a conversation from another terminal](docs/sessions.md#resume-an-existing-cli-session) · [Why one window per session?](https://yunxin.github.io/rethink-terminal/own-os-window/)

### Comment on terminal output

[Select a few words in the terminal](docs/comment.md) and type your question. AgentTerm sends the exact quote with your comment, even if it’s hundreds of lines back.

[![A question about a proposed five-minute batch window, attached to the words “every five minutes” in the terminal.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/comment-brainstorm-a2fc500f1c2c.webp)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/comment-brainstorm-a2fc500f1c2c.webp)

You can comment wherever you see terminal output, even [with a document open in the same window](#combined-view).

<a name="plan-draft-and-revise-in-place"></a>

### Suggest edits in any Markdown document

**Type directly over a sentence** without worrying about typos or formatting. Even a few rough words can convey your intent. Your agent revises the file to match.

[How to get a draft ready for review](docs/plan.md) · [Why the document and terminal share a window](https://yunxin.github.io/rethink-terminal/files-in-terminal/)

<a name="review-changes-with-context"></a>

### Review your agent’s changes

After your agent changes the code, send `@produce-review.md` to see a [curated review](docs/review.md) of its work in the same AgentTerm window. The agent selects the changes that need your attention, explains them beside the code and flags decisions for you to confirm. You can ask for the full diff at any time.

Comment on a line of code or the agent’s explanation, then check the fix in place. You can keep the terminal beside the review, as in the [spec example](#combined-view).

### Your terminal follows you into Chrome

Click a web link in AgentTerm and your terminal moves into [Chrome’s side panel](docs/chrome-panel.md), continuing the same conversation.

Someone sends you a pull request in chat? Open it in Chrome and start Claude Code or Codex right there in the panel. The link is already in the first prompt.

Select a reviewer’s question and ask your agent, “Do we have a test for this?”

<a href="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/chrome-pull-request-ead3b59177fb.webp"><img src="https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/readme/chrome-pull-request-ead3b59177fb.webp" width="984" alt="A sample pull request in Chrome. A reviewer asks whether reconnecting resets the request count. The selected question has a private prompt to check for a test, with the ongoing AgentTerm session alongside."></a>

[Set up the optional Chrome extension and check its permissions](docs/chrome-panel.md#add-the-extension-to-chrome)

<a name="make-it-fit"></a>
<a name="extend-it-further"></a>
<a name="improve-agentterm-as-you-use-it"></a>

### Improve AgentTerm while using it

You can keep working in AgentTerm while your agent adds a feature you need. The next window you open picks up the change automatically. Once the change is committed, a banner lets you restart your current session with the new feature in one click.

[Why I run AgentTerm from source](https://yunxin.github.io/rethink-terminal/run-from-source/)

## Demo

[Watch the 47-second tour](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-demo-e15f93a91bc1.gif) of sessions, terminal comments, documents, code reviews and phone access. [Try AgentTerm](#quick-start)

[macOS tiles](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/frames/sessions-1.png?v=7bf806f6fa73) · [Windows taskbar](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/frames/sessions-2.png?v=9d883735668d) · [Session picker](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-session-resume.png) · [Comment](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/frames/comment.png) · [Document](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/frames/docs-3.png?v=08a1a3cecb05) · [Review](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/curated-review-example.png) · [Phone](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/hero-phone-voice-bdfc76906a51.png)

<a id="or-start-with-the-terminal-plans-and-reviews"></a>
<a name="macos"></a>
<a name="windows-with-wsl"></a>

## Manual setup

The [Quick start](#quick-start) uses two Git clones. AgentTerm runs from `~/agent-term`, which you can reuse across projects. The guides for document feedback and code reviews live in your project under `ai/agent-threads`. That lets you reference a guide directly in your prompt, as in `@produce-review.md`.

To set this up yourself, clone [agent-term](https://github.com/albertwujj/agent-term) and [agent-threads](https://github.com/albertwujj/agent-threads). See the [setup guide](docs/setup.md#install-the-terminal) for details specific to your platform. [Update both checkouts](docs/dev/install.md#update-an-existing-checkout) together.

<a id="where-to-go-next"></a>

## What's next

- [Open files](docs/viewer.md#find-and-open-a-file) with `Ctrl/Cmd+Shift+U`, including files the agent hasn’t mentioned.
- [Copy into other apps](docs/copy.md) with smart formatting.
- [Jump to a line in your JetBrains IDE](docs/ide.md) from a reference in the terminal.
- The [full setup](docs/setup.md#recommended-setup) adds guides for [sharing a checkout](docs/lock.md), [long jobs](docs/jobs.md) and interpreting [voice input from your phone](docs/phone.md#reply-from-the-same-terminal).

### Phone companion

[See which agents need you and reply from your phone](docs/phone.md) while they keep working on your computers. [Phone setup](docs/phone.md#setup) requires a relay you host. Voice replies also need recording and transcription.

<a name="why-extend-the-terminal"></a>
<a name="why-expand-the-terminal"></a>
<a name="why-build-on-the-terminal"></a>
<a name="terminal-as-the-foundation"></a>
<a name="the-terminal-is-only-the-foundation"></a>
<a name="transforming-the-terminal-into-an-agent-workspace"></a>
<a name="turning-the-terminal-into-an-agent-workspace"></a>

## How it works

AgentTerm runs your CLI in your shell using Electron, xterm.js and node-pty. It recognizes file paths, review links and web links in terminal output. You can [open a document or web page with a click](docs/clicks.md). AgentTerm checks and opens `review://` links automatically.

You can also [find a document in your project](docs/viewer.md#find-and-open-a-file) by name and open it directly. Or open a link someone shared in chat and [start a session right there in Chrome](docs/chrome-panel.md).

<a name="a-stable-interface-between-agents-and-agentterm"></a>

[Agent-threads](https://github.com/albertwujj/agent-threads) gives agents a shared way to read feedback and record replies in files. The same guides work across CLIs. [How the text interface works](https://yunxin.github.io/rethink-terminal/plain-text-interface/)

[Component layers](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/agentterm-capabilities.svg?v=b8ddfd59a51c) · [System architecture](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/architecture.svg?v=7dcf7402781f) · [What AgentTerm reads, writes and connects to](SECURITY.md#what-agentterm-touches) · [Design notes](https://yunxin.github.io/rethink-terminal/)

## Contributing

If you’ve improved AgentTerm for your work, [share the change](CONTRIBUTING.md) so others can use it too.

[MIT licensed](LICENSE) · [No telemetry, no AgentTerm account](SECURITY.md#what-agentterm-touches)
