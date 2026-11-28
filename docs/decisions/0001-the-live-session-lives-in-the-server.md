# 0001. The Live session lives in the server

> **TL;DR:** The page only captures and plays audio. A Node process on the same computer holds
> the Gemini Live session, the API key and the MCP client, and relays audio between the page and
> Gemini.

Accepted · November 2026

## Context

Gemini Live can be opened from a browser with a short-lived token. But the tools are MCP
servers started as local processes, and every function call must reach them; the approvals
must be decided by something the model and the page cannot write to.

## Decision

- `src/server.ts` serves the built page on `127.0.0.1:4320` and a WebSocket on `/ws`.
- The page sends 16 kHz PCM16 in binary frames and gets 24 kHz PCM16 back, with JSON events for
  transcripts, tool states and approval cards.
- The server opens the Live session with the key from `GEMINI_API_KEY` (or `GOOGLE_API_KEY`),
  from the environment or a `.env` file.
- The MCP server runs as a child process of tino-voice, over stdio.

## Alternatives considered

- **Gemini Live from the browser, tools through the server.** Saves one audio hop, but splits
  the conversation's state between two places, and the decision about a spoken yes would rest
  on transcripts the page reports.
- **A desktop app.** More to build and package; the browser already has good audio capture and
  echo cancellation.

## Consequences

- One relay hop for audio, on the same machine.
- Everything that decides about approvals runs in one process the model cannot reach.
- The page must be opened on the computer that runs tino-voice
  ([0008](0008-its-own-origin-one-page-at-a-time.md)).
