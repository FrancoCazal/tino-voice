# 0005. A strict yes

> **TL;DR:** A reply approves only if it is short, has a word of assent, and has no word of
> refusal or doubt. Anything unclear leaves the write waiting.

Accepted · November 2026

## Context

People answer in many ways: "sí", "dale", "ok, guardalo", "no sé, esperá". A misread yes writes
something the person did not want; a misread no costs a button press.

## Decision

- `classifyReply` lowercases, removes accents and punctuation, and splits into words.
- More than 8 words is conversation, not an answer.
- A phrase of doubt ("no sé", "capaz", "tal vez", "maybe", "a ver") means neither.
- Any word of refusal ("no", "cancelá", "esperá", "stop", "wait") means no, even next to a yes.
- A word of assent ("sí", "dale", "confirmo", "ok", "listo", "yes", "sure"), or "de una", means
  yes.
- Anything else is neither, and the write keeps waiting.

## Alternatives considered

- **Ask the model whether the person agreed.** The model would decide again, through another
  door.
- **A looser match.** "Sí, pero esperá" would approve.

## Consequences

- Spanish and English replies both work; other languages fall back to the buttons.
- Some real yeses are missed and need a second try or a click, by design.
- The tests cover the lists, the doubt phrases and the length limit (`test/parsers.test.ts`).
