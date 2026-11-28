# 0008. Its own origin, one page at a time

> **TL;DR:** The WebSocket accepts upgrades on `/ws` only from the page tino-voice serves, and
> one conversation runs at a time: a new page takes over from the old one.

Accepted · November 2026

## Context

The socket can call tools and answer approvals. Any other site open in the same browser can try
to open a WebSocket to `127.0.0.1`, and browsers send no CORS preflight for WebSockets; only the
`Origin` header tells them apart.

## Decision

- The server listens on `127.0.0.1` by default.
- An upgrade is accepted only on `/ws` with an `Origin` of `http://127.0.0.1:<port>`,
  `http://localhost:<port>` or the configured address; anything else gets 403.
- Frames are capped at 1 MiB.
- A new connection closes the previous one with code 4000, "Another page took over", which
  declines whatever that page had waiting ([0006](0006-declined-unless-answered.md)).

## Alternatives considered

- **A token in the page's URL.** Also works; the origin check needs nothing from the person.
- **Several conversations at once.** Two pages would share one MCP server and its questions,
  and a spoken yes could land on the wrong one.

## Consequences

- Opening the page from another device, or by the machine's network address, is refused unless
  `host` is set and the address matches.
- A second tab silently ends the first conversation.
