# Roadmap

0.2 talks to TINO and WhisperDocs through writegate, with writes approved by voice or button.
Everything but the model is tested: the page, the audio, the server, the MCP side and the
approvals, with a stand-in for Gemini. The real model comes first.

## To check

- **A conversation with the real Gemini Live.** The stand-in sends the messages the Live API
  documents. With a key: latency from the end of a sentence to the first audio, whether the
  model asks the question in one sentence and waits as instructed, how it handles `[app]`
  messages, and how often recognition gets "sí" and "dale" right with and without headphones.
- **Firefox and Safari.** Only Chromium runs the smoke test.
- **A published repository.** It is not on GitHub yet; the README's links assume it will be.

## 0.3: longer conversations

- **Session resumption.** The Live API ends sessions after a time and sends `goAway` first;
  today the page shows the warning and the conversation ends. Resume with the session handle
  instead, keeping the writes that wait.
- **Voice approval per tool.** Today `voiceConfirm` is one switch. A per-tool setting would let
  saves be approved by voice while anything that cannot be undone takes a button.
- **Several writes waiting.** A spoken reply answers none of them; a reply that names the card,
  "the first one, yes", could.

## Later

- **Another realtime model** behind the same `LiveLike` interface, such as an OpenAI-compatible
  realtime endpoint, so the voice is not tied to one provider.
- **From a phone,** over the local network, which needs TLS for the microphone and an origin
  check that knows the address ([0008](decisions/0008-its-own-origin-one-page-at-a-time.md)).
