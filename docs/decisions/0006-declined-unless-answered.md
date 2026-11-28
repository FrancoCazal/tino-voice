# 0006. Declined unless answered

> **TL;DR:** A write that nobody answers in 55 seconds is declined. So is one whose function
> call the model cancels, and every write still waiting when the page closes.

Accepted · November 2026

## Context

MCP requests time out at 60 seconds on the server's side. A question left open past that is
answered by nobody, and a write must never run because something timed out.

## Decision

- `answerTimeoutSeconds` defaults to 55 and cannot exceed 58, so the decline reaches writegate
  before its request ends.
- A `toolCallCancellation` from Gemini declines the write still waiting for that call.
- When the page's socket closes, the session declines everything waiting, then closes the Live
  session.
- Only the first answer counts; a later click or reply on the same question does nothing.

## Alternatives considered

- **Keep waiting until the person comes back.** The MCP request would end without an answer.
- **Run on timeout if the person said nothing.** Silence is not consent.

## Consequences

- A slow answer means asking again: the model can call the tool again, and writegate makes a new
  proposal.
- Closing the tab is a safe way to cancel everything.
