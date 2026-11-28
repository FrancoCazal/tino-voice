# 0002. Writes go through writegate

> **TL;DR:** tino-voice does not decide which tools write or how a write is approved. It talks
> to writegate's MCP proxy, which stands in front of the knowledge base and asks before every
> write.

Accepted · November 2026

## Context

TINO and WhisperDocs are separate MCP servers with their own tools. Classifying their tools,
binding an approval to exact arguments and running a write once are already writegate's job,
and are tested there.

## Decision

- The configuration's `mcp` names the server to start. `"writegate-mcp"` runs the writegate
  bundled with tino-voice, on the same Node.
- `writegate.config.json` lists the knowledge base as an upstream, marks its reads, and hides
  what should not be reachable by voice. Every other tool is a write.
- writegate asks through form elicitation; tino-voice declares that capability and answers the
  question ([0007](0007-any-servers-yes-or-no-question.md)).
- `approvalPage` is `false` in the examples: the card in tino-voice's page is where approvals
  happen.

## Alternatives considered

- **tino-voice's own list of writes.** A second place to keep in sync with each server, and a
  second implementation of what writegate already guarantees.
- **Let the knowledge base confirm its own writes.** Some servers do, and tino-voice answers
  those too; but a server that does not would write without asking.

## Consequences

- WhisperDocs works with two configuration files and no code
  ([setup](../setup.md#with-whisperdocs)).
- One writegate configuration can list several upstreams, so one conversation can reach notes
  and team documents.
- The examples hide WhisperDocs' delete and move, which cannot be undone, and its field
  extraction, which takes a JSON Schema nobody says out loud.
