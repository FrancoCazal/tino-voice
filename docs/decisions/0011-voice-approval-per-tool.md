# 0011. Voice approval per tool

> **TL;DR:** `voiceConfirmTools` says, tool by tool, whether a spoken answer counts, over
> `voiceConfirm`. Saves can be approved by voice while a tool whose writes cannot be undone
> takes the buttons.

Accepted · November 2026

## Context

`voiceConfirm` was one switch for every write. Speech recognition can mishear
([0004](0004-only-the-persons-microphone-can-approve.md)): a fair cost for a save that can be
removed, a poor one for a replace or a delete. Turning voice off for every tool to protect one
made the common case slower.

## Decision

- `voiceConfirmTools` maps a tool to `true` or `false`, such as `{ "vault_replace_raw": false }`.
  A tool it does not list takes `voiceConfirm`.
- A tool is named as the model sees it (`tino__vault_replace_raw`) or bare (`vault_replace_raw`).
  The full name wins, as in `labels`.
- A question's tool is the function call it was matched to. A question that cannot be tied to a
  call takes the buttons.
- Each card carries `voice`. A card that takes the buttons says "Answer with the buttons", and
  the model's `waiting_for_confirmation` response tells it to ask for them.
- A clear yes or no for a card that takes the buttons answers nothing, and the model is told,
  once per card, that the card takes the buttons.
- The TINO example sets `vault_replace_raw`, which replaces a source, to `false`.

## Alternatives considered

- **A list of tools that take the buttons.** Shorter for the common case, but it cannot say
  "buttons for everything except saves".
- **Read it from writegate's configuration.** writegate decides what a write is; how the person
  answers is tino-voice's concern, and some servers ask their own questions
  ([0007](0007-any-servers-yes-or-no-question.md)).
- **`voiceConfirm` as a boolean or a map.** One key instead of two, with a value whose type
  changes.

## Consequences

- `test/session.test.ts` covers a tool set to `false`, the other tools still taking a spoken yes,
  one tool by voice while the rest take the buttons, and a full name winning over a bare one.
- With `voiceConfirm: false`, a spoken yes or no while a write waits now reaches the model as a
  notice that the card takes the buttons, where 0.2 ignored it.
