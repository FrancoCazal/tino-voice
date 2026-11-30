# 0010. Resume the session after goAway

> **TL;DR:** Every Live connection asks for session resumption handles. When the Live API says
> it will end the connection, tino-voice opens a new one with the last handle and moves the
> conversation to it. The writes waiting stay: they live in the MCP client, not in the
> connection.

Accepted · November 2026

## Context

A Live API connection lasts about ten minutes. Before it ends, the server sends `goAway` with
`timeLeft`, then closes the connection as ABORTED. Context window compression lifts the limit on
a session's length, not on a connection's. With `sessionResumption` in the setup, the server
sends `sessionResumptionUpdate` messages with `newHandle` and `resumable`, and a new connection
that sets that handle continues the same session. The Live API's documentation says a handle is
valid for two hours after the session ends, and that `resumable` is false while the model runs
function calls or generates.

In 0.2, `goAway` only changed the status, and the conversation ended with the connection,
declining every write waiting ([0006](0006-declined-unless-answered.md)).

## Decision

- Every connection sets `sessionResumption`. The session keeps the last `newHandle` that came
  with `resumable: true`.
- A tool call marks the session as not resumable until the next update: the handle is from
  before the call.
- On `goAway`, the session moves at once if the last update was resumable and no function call
  is waiting for its response. Otherwise it moves at the next resumable update or, if the
  connection ends first, from the last handle there is.
- The session opens its connections through the server's `connectLive(handlers, handle)` and
  listens to the one in use only. Messages from the old connection after the move are ignored.
- While the new connection opens, the page shows "Reconnecting…", microphone audio is dropped,
  and text for the model (typed text, `[app]` notices, function responses) waits and goes to the
  new connection.
- A function response the old connection was still waiting for goes to the new one as an `[app]`
  message, with the response in JSON: the resumed session may not know the call's id.
- If the new connection fails to open, the conversation stays on the old one and tries again
  when it ends. If that fails too, the conversation ends with "Could not resume the session".
- A connection that closes without a `goAway` ends the conversation, as in 0.2.
- A move does not touch the writes waiting: the question is an open MCP request, and the answer
  clock and the card numbers belong to the session.

## Alternatives considered

- **A new session with a summary.** The model would lose the conversation and have to be told
  about each write waiting.
- **Resume after any close.** A close without `goAway` can be an error the same handle would
  repeat. Resuming after a dropped connection is left for later.
- **Transparent resumption**, where each update says which client message the handle includes,
  so the client can replay the rest. The SDK accepts it on Vertex AI only, not on the Gemini API.

## Consequences

- A conversation runs past a connection's ten minutes, with its cards still on screen and still
  answerable by voice or button.
- What is said while the new connection opens, about the time of one connect, is lost; the page
  shows that it is reconnecting.
- A move from a handle older than the last turn makes the model forget that turn. The `[app]`
  messages still tell it how each write ended.
- `test/resumption.test.ts` and `test/server.test.ts` cover the move against the stand-in. How
  the real Gemini sends handles, and how a resumed session continues, are on the roadmap's
  "To check".
