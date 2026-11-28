# 0003. Answer the model at once, keep the request open

> **TL;DR:** When a write needs approval, Gemini gets a function response right away saying
> nothing ran yet, while the MCP request stays open until the person answers. The write's result
> reaches Gemini later, as a message from the app.

Accepted · November 2026

## Context

A spoken conversation cannot freeze while a question waits: the model has to ask it out loud.
But the MCP request that carries writegate's question must stay open until the answer, and the
write's result arrives on that same request.

## Decision

- When the question arrives, the session answers the function call with
  `status: "waiting_for_confirmation"`, the summary, and the instruction to say in one short
  sentence what will be done, ask, and not call the tool again.
- The MCP request stays open. When it returns, the session sends Gemini a text starting with
  `[app]`: the action finished with its result, or did not run and why.
- The built-in instructions say messages starting with `[app]` come from the app, not the
  person, and that the model must not say a write is done before it hears the result.
- Function declarations are non-blocking by default; `nonBlockingTools: false` is there for a
  model that does not support it.

## Alternatives considered

- **Hold the function response until the answer.** The model goes silent with the question
  unasked, and the person talking into that silence would interrupt the call.
- **Answer with the result only.** The model would have nothing to say while it waits.

## Consequences

- The model can talk about other things while a write waits, and the card stays on screen.
- The model hears the outcome in a message it did not ask for; the instructions are what keep
  it from mistaking that message for the person.
