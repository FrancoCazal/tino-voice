# 0005. A strict yes

> **TL;DR:** A reply approves only if it is short, has a word of assent, and has no word of
> refusal or doubt. Anything unclear leaves the write waiting.

Accepted · November 2026

## Context

People answer in many ways: "yes", "sure", "ok, save it", "not sure, wait", and in Spanish "sí",
"dale", "no sé, esperá". A misread yes writes something the person did not want; a misread no
costs a button press.

## Decision

- `classifyReply` lowercases, removes accents and punctuation, and splits into words.
- More than 8 words is conversation, not an answer.
- A phrase of doubt ("maybe", "not sure", and in Spanish "no sé", "tal vez", "capaz", "a ver")
  means neither.
- Any word of refusal ("no", "stop", "wait", "cancel", and in Spanish "cancelá", "esperá") means
  no, even next to a yes.
- A word of assent ("yes", "sure", "ok", "approve", and in Spanish "sí", "dale", "confirmo",
  "listo"), or "de una", means yes.
- Anything else is neither, and the write keeps waiting.

## Alternatives considered

- **Ask the model whether the person agreed.** The model would decide again, through another
  door.
- **A looser match.** "Yes, but wait" would approve.

## Consequences

- Spanish and English replies both work; other languages fall back to the buttons.
- Some real yeses are missed and need a second try or a click, by design.
- The tests cover the lists, the doubt phrases and the length limit (`test/parsers.test.ts`).
