# 0012. A reply that names the card

> **TL;DR:** Each card waiting has a number on screen. With several waiting, a spoken reply
> answers the one it names by its number, "the first one, yes", and still has to pass the strict
> yes. A reply that names none, or more than one, answers nothing.

Accepted · November 2026

## Context

In 0.2, with two writes waiting, a spoken reply answered neither and the model asked for the
buttons ([0004](0004-only-the-persons-microphone-can-approve.md)). The model can ask for two
saves in one turn, and a person who can answer one by voice expects to answer two the same way.
Guessing which card a plain "yes" was for would let the order in which questions arrive decide
what runs.

## Decision

- A card gets the lowest number no other waiting card has, and keeps it while it waits. The page
  shows it on the card's tab and sorts the cards by it; the model gets it as `card` in the
  `waiting_for_confirmation` response.
- `namedCard` reads the reply after `classifyReply` has: ordinals ("first", "second", "last", and
  in Spanish "primera", "segunda", "última"), digits ("2", "2nd"), and number words after
  "number" or "card" ("number two", and in Spanish "la dos", "número dos"). "One" alone does not
  count, so "yes, that one" names nothing; neither does the "second" in "one second" or, in
  Spanish, "un segundo".
- With one write waiting, a plain yes answers it, as in 0.2, and so does a reply that names it. A
  reply that names another number answers nothing.
- With several waiting, a reply that names one answers that one. A reply that names none, more
  than one, or one that is not waiting answers nothing, and the model is told which numbers wait
  and how to answer.
- The other rules stay: the reply comes from the microphone, began after that card's question,
  is a strict yes or no ([0005](0005-a-strict-yes.md)), and the card's tool takes a spoken answer
  ([0011](0011-voice-approval-per-tool.md)).

## Alternatives considered

- **The newest card, or the one the model asked about last.** The person would have to know the
  order questions arrived in, or the model would decide which write a yes is for.
- **"Yes to both".** One utterance approving several writes is a larger mistake when
  recognition is wrong; each card takes its own answer.
- **Numbers that count up for the whole conversation.** Stable, but "card 7, yes" reads worse
  than "the first one, yes" when two cards wait.

## Consequences

- "The first one, yes" and "la segunda, no" answer one card each. The page's hint on each card
  says how: "number 2, yes", and in Spanish "la 2, sí".
- A reply begun before a card was asked cannot answer it, even by naming its number.
- `test/parsers.test.ts` lists what names a card and what does not; `test/session.test.ts`
  covers naming, the last card, two cards named, a number not waiting, and numbers reused.
