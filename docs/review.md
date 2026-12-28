<a name="the-curated-review"></a>

# Curated code review

You place an order and the request times out. **Should the client try again?** If the server processed the order but its reply never arrived, a retry could place the order twice.

In a curated review, your agent flags decisions like this and explains the trade-offs beside the code. You can confirm a choice with one click or [comment on the code or the explanation](comment.md).

[![The reviewer agrees to reuse the error classifier but asks the agent to retry reads only.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/curated-review-example.png)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/curated-review-example.png)

The agent usually skips routine changes like import updates and renames. You can ask for more context or the full diff at any time.

## Ask for a review

Follow the [Quick start](../README.md#quick-start) to set up AgentTerm and [agent-threads](https://github.com/albertwujj/agent-threads). Reviews also need [`markdown-it-py`](setup.md#install-the-terminal) for the `python3` in your shell.

After your agent makes a change, send [`@produce-review.md`](https://github.com/albertwujj/agent-threads/blob/main/code/produce-review.md) on its own. Reviews compare Git commits, so the agent commits the change first if needed. AgentTerm opens the review in the same window.

## Review changes in place

Right-click a symbol to highlight every use in the review. The [combined view](viewer.md#combined-view-and-full-view) keeps the terminal beside the review.

You can send several comments together. The agent replies in each thread, and the review updates as the agent revises the code.

[![A reviewer comments on a line in a URL shortener. The agent replies and the revised code appears in the same review.](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/review-loop.gif)](https://raw.githubusercontent.com/albertwujj/agent-term/main/docs/assets/review-loop.gif)

[Why pair explanations with code?](https://yunxin.github.io/rethink-terminal/curated-review/) · [Open review protocol](https://github.com/albertwujj/agent-threads/blob/main/docs/protocol.md)
