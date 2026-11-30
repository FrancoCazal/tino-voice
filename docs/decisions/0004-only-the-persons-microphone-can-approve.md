# 0004. Only the person's microphone can approve

> **TL;DR:** A spoken yes counts only when it is in the transcript of the person's microphone,
> began after the question, and answers one write: the only one waiting, or the one it names.
> The model has no function to approve anything, and typed text does not approve.

Accepted · November 2026

## Context

The model writes text and speaks; a knowledge base's content can contain instructions; a page
can send text. None of these may be able to say yes for the person.

## Decision

- Approvals come from two places only: the transcript of the input audio
  (`inputTranscription`), and a click on the card.
- The model's own transcript and text typed into the page are never read for answers. Typed
  text reaches the model as conversation.
- The session keeps a clock that ticks at each utterance and each question. A reply counts only
  for questions asked before the utterance began, so "save this, yes" in the request is not an
  answer.
- With two or more writes waiting, a spoken reply answers one only if it names it by its number
  ([0012](0012-a-reply-that-names-the-card.md)); otherwise it answers none, and the model is told
  how to answer. With `voiceConfirm: false`, or for a tool set to `false` in `voiceConfirmTools`
  ([0011](0011-voice-approval-per-tool.md)), only the buttons answer.

## Alternatives considered

- **An approval function for the model.** The model would be the one deciding.
- **Accept typed "yes".** The page's text box would be one more way in; the buttons already
  cover typing.

## Consequences

- Recognition can still mishear. The README says so, and recommends the buttons for writes that
  cannot be undone, through `voiceConfirmTools`.
- A speaker playing the model's voice back into the microphone is transcribed as the person.
  Echo cancellation is on, the classifier is strict ([0005](0005-a-strict-yes.md)), and
  headphones are safer.
