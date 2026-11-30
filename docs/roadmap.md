# Roadmap

0.3 talks to TINO and WhisperDocs through writegate, with writes approved by voice or button,
and keeps a conversation going past the Live API's connection limit. Everything but the model is
tested: the page, the audio, the server, the MCP side, the approvals and session resumption,
with a stand-in for Gemini. The real model comes first.

## Done in 0.3: longer conversations

- **Session resumption.** After `goAway`, the conversation moves to a new connection that
  resumes the session from its last handle, with the writes waiting kept
  ([0010](decisions/0010-resume-the-session-after-goaway.md)).
- **Voice approval per tool.** `voiceConfirmTools` lets saves be approved by voice while a tool
  that cannot be undone takes the buttons ([0011](decisions/0011-voice-approval-per-tool.md)).
- **Several writes waiting.** Each card has a number, and a reply that names one, "the first
  one, yes", answers it ([0012](decisions/0012-a-reply-that-names-the-card.md)).

## To check

- **A conversation with the real Gemini Live.** The stand-in sends the messages the Live API
  documents. With a key: latency from the end of a sentence to the first audio, whether the
  model asks the question in one sentence and waits as instructed, how it handles `[app]`
  messages, and how often recognition gets a short "yes" right, and "sí" or "dale" in Spanish,
  with and without headphones.
- **Session resumption with the real Gemini.** How often `sessionResumptionUpdate` arrives and
  whether it is resumable when `goAway` comes, how much `timeLeft` gives, how long the new
  connection takes to open, and whether the resumed model remembers the card it asked about.
- **Naming a card out loud.** How recognition writes "the first one, yes", "number two" and, in
  Spanish, "la dos" against "las dos", and whether the model asks about each card by its number.
- **The smoke test on 0.3.** It needs Playwright, which was not installed where 0.3 was built.
  The numbered cards and the reconnecting status were looked at by hand against the stand-in;
  `docs/confirm.png` still shows a card without its number.
- **Firefox and Safari.** Only Chromium runs the smoke test.

## Later

- **Resume after a dropped connection,** one that closes without `goAway`, with a limit on
  attempts so an error the handle repeats does not loop.
- **Another realtime model** behind the same `LiveLike` interface, such as an OpenAI-compatible
  realtime endpoint, so the voice is not tied to one provider.
- **From a phone,** over the local network, which needs TLS for the microphone and an origin
  check that knows the address ([0008](decisions/0008-its-own-origin-one-page-at-a-time.md)).
