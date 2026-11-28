# 0007. Any server's yes-or-no question, and nothing else

> **TL;DR:** tino-voice answers an MCP form that asks one yes-or-no question, whatever its field
> is called. A form that asks for anything else is declined without being shown.

Accepted · November 2026

## Context

writegate asks with a form whose one field is the boolean `approve`. WhisperDocs asks its own
questions with a `confirm` field. A form that asked for free text or several fields could not be
filled by a voice or a button, and showing it would invite answers the session cannot check.

## Decision

- The MCP client declares form elicitation.
- `yesNoField` reads the requested schema: one boolean property gives its name; no properties
  means accept or decline; anything else is declined at once.
- URL-mode elicitation is declined.
- The question's message is parsed for writegate's format (summary, `Arguments:`, `Digest:`);
  another server's message shows its first line as the summary.

## Alternatives considered

- **Only writegate's field name.** WhisperDocs would need writegate even for its own questions.
- **Show any form.** The session could not tell a yes from free text.

## Consequences

- `test/other-servers.test.ts` runs a server that asks with `confirm`.
- A server that needs more than yes or no from the person does not work through tino-voice.
