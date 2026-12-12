# Set up AgentTerm

AgentTerm [runs from source](https://yunxin.github.io/rethink-terminal/run-from-source/) on macOS, and on Windows through WSL. There is no installer and no release to download: you keep a clone of this repo and run it from there, so the source you have is the terminal you get.

Your clone follows `stable/mac` on macOS or `stable/windows` on Windows. Each is the newest commit from `main` that has been in use on that platform, and a pull brings yours up to it. The agent-threads guides change together with AgentTerm, so their clone follows the same one.

## Recommended setup

Set up the terminal and its local components together: plans and reviews, the checkout lock, long jobs, and the voice interpretation guide. Phone access and IDE integration have [separate setup](#phone-and-ide-integration).

<a id="the-basic-setup"></a>

### Install the terminal

1. Install Node.js.
2. Clone `https://github.com/albertwujj/agent-term` to `~/agent-term`, beside your projects, at `stable/mac` on macOS or `stable/windows` on Windows: `git clone -b stable/mac https://github.com/albertwujj/agent-term ~/agent-term`. If it is already cloned, `git switch stable/mac` in it moves it there. One clone serves them all.
3. On macOS, run `npm ci` in it, once.
4. For reviews, install the `markdown-it-py` package for the `python3` your shell runs: `python3 -m pip install markdown-it-py`.

On Windows the clone lives in WSL, where the shell and your agents run; Node.js is needed on both sides, and the launch installs the window's dependencies itself. The [platform instructions](dev/install.md) have the prerequisites and the exact commands.

### Add the local components

Clone each of these four repos into its own folder under `ai/`, in the project folder where you run your AI CLI. Keeping the guide files inside that folder and out of `.gitignore` lets your CLI's `@` completion find them as ordinary project files. [Other placements](conventions.md#placement) may work too, depending on your CLI.

```bash
git clone -b stable/mac https://github.com/albertwujj/agent-threads ai/agent-threads
git clone https://github.com/yunxin/agent-lock ai/agent-lock
git clone https://github.com/yunxin/agent-jobs ai/agent-jobs
git clone https://github.com/albertwujj/voice-to-agent ai/voice-to-agent
```

Clone agent-threads at the same `stable/` one as AgentTerm, so `stable/windows` on Windows. One agent-threads clone covers both plans and reviews. On Windows, these clones live in WSL with your project. For an existing setup, reuse the clones you already have, with agent-threads switched to the same one as AgentTerm.

The voice-to-agent clone provides instructions for interpreting dictated input. Recording and transcription are configured with [phone access](#phone-and-ide-integration).

### Launch and start using it

Open an AgentTerm window from the project you want to work in rather than from the clone, so the agent starts in that directory:

```bash
npm --prefix ~/agent-term run start
```

[Sessions](sessions.md) covers how to start an agent, or pick up one from before this terminal.

The [suite guides](suite.md#using-the-components) cover writing on plans, requesting a curated review, taking the checkout lock, and starting long jobs. Cloning makes these capabilities available; the guides tell your agent when and how to use them.

## Terminal only

For a smaller setup, follow the [Install the terminal](#install-the-terminal) and [Launch and start using it](#launch-and-start-using-it) sections above. You can add any of the local components later.

<a id="optional-suite"></a>

## Phone and IDE integration

- [Phone access](phone.md#setup) needs an agent-stream-hub relay you host. To reply by voice, also follow the hub's [voice input setup](https://github.com/albertwujj/agent-stream-hub/blob/main/docs/setup.md#optional-voice-input) for recording and transcription; the voice interpretation guide is already included above.
- [IDE integration](ide.md) needs the IntelliJ Navigator plugin installed in your IDE.
