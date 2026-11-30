![tino-voice](docs/brand/banner-1280x320.png)

# tino-voice

Talk to your documents. tino-voice is a real-time voice interface for knowledge bases that
speak MCP: you speak, Gemini Live answers out loud, and it reads the knowledge base through its
MCP tools. When it wants to change something, it asks first, and the write runs only after you
say yes, or click.

It was built for TINO, my second brain (a private MCP server), and runs
[WhisperDocs](https://github.com/FrancoCazal/WhisperDocs), my RAG engine, with a different
configuration and no code of its own.

![TINO: a save waiting for an answer](docs/confirm.png)

TypeScript, Node 22 or later, React on the page.

> **Status: 0.3.** Everything but the model is tested: the page, the audio, the server, the MCP
> side, the approvals and session resumption, with a stand-in for Gemini, and the connection to
> the real TINO and WhisperDocs servers. A conversation with the real Gemini Live needs your API
> key: see [What is not tested](#what-is-not-tested).

## How it works

```
browser ──WebSocket──▶ tino-voice (Node) ──Live API──▶ Gemini Live
 mic, 16 kHz PCM        │   function calls, transcripts, 24 kHz audio back
 speakers, 24 kHz       │
                        └──MCP, stdio──▶ writegate-mcp ──MCP──▶ TINO
                                          approvals, once-only writes
```

- **Audio.** The page captures the microphone in an AudioWorklet, resamples it to 16 kHz PCM16
  and streams it in 40 ms chunks. Gemini's 24 kHz audio is queued and played back; when you
  talk over it, playback stops at once.
- **Tools.** tino-voice lists the MCP server's tools and declares them to Gemini as functions.
  A function call becomes an MCP tool call, and a read's result goes back as the function's
  response.
- **Writes.** The MCP server is [writegate](https://github.com/FrancoCazal/writegate) in front of
  TINO or WhisperDocs. A write becomes a proposal, and writegate asks for approval through MCP elicitation.
  tino-voice answers Gemini at once that the write is waiting, shows the card above, and keeps
  the MCP request open until you answer. When you say yes, writegate runs the write once, with
  the arguments on the card, and its result reaches Gemini as a message from the app.
- **Longer conversations.** The Live API ends a connection after about ten minutes and says so
  first, with `goAway`. tino-voice opens a new connection that resumes the session from its last
  handle and carries on there; the cards waiting stay on screen.

## Who approves

The model cannot approve anything. It has no function for it, and a yes counts only when:

- it is in the transcript of **your microphone**, not in what the model says or in text typed
  into the page;
- it was said **after the question**: "save this, yes" in the request is not an answer;
- it is a short, plain yes. "Yes", "sure" or "ok" approve, and so do Spanish ones such as "sí"
  or "dale"; anything with a "no", "wait" or "not sure" in it does not. Unclear speech leaves
  the write waiting;
- it answers **one** write. With one waiting, a plain yes does. With several, each card has a
  number, and the reply names one: "the first one, yes", or "la segunda, sí" in Spanish. A reply
  that names no card, or two, answers nothing.

A server that asks its own questions gets the same treatment: tino-voice fills the one yes-or-no
field of its form, whatever it is called (writegate's `approve`, WhisperDocs' `confirm`). A form
that asks for anything else is declined without being shown.

A write nobody answers in 55 seconds is declined. So is one the model cancels, or one still
waiting when the page closes. With `"voiceConfirm": false`, only the buttons approve, and
`voiceConfirmTools` sets it per tool: saves can be approved by voice while a replace takes the
button.

The page's socket accepts connections from its own origin only, so another site open in the same
browser cannot talk to your tools or answer for you.

## Running it

You need Node 22, a [Gemini API key](https://aistudio.google.com/apikey) and an MCP server. For
TINO, also [uv](https://docs.astral.sh/uv/) and its repository.

```bash
git clone https://github.com/FrancoCazal/tino-voice.git
cd tino-voice
npm ci
npm run build
```

Copy the two files of [`examples/tino`](examples/tino) next to `package.json` and set the path
to TINO in `writegate.config.json`:

```json
"args": ["run", "--directory", "C:/path/to/SecondBrain", "tino"]
```

Put the key in a `.env` file:

```
GEMINI_API_KEY=...
```

Then `npm start` and open http://127.0.0.1:4320. `npm start -- --config path/to/tino-voice.config.json`
uses another configuration. Chrome or Edge; allow the microphone. Use
headphones if you can: echo cancellation is on, but a speaker playing the model's question back
into the microphone is worth avoiding.

## With WhisperDocs

![WhisperDocs: a note waiting to be added](docs/whisperdocs.png)

[`examples/whisperdocs`](examples/whisperdocs) points tino-voice at WhisperDocs' MCP server,
inside its Docker stack. Start the stack (`docker compose up` in WhisperDocs), copy the two files
next to `package.json`, and set the path to its `docker-compose.yml`:

```json
"args": ["compose", "-f", "C:/path/to/WhisperDocs/docker-compose.yml", "exec", "-T", "api", "python", "-m", "app.mcp"]
```

By voice you can search the documents, get WhisperDocs' own cited answer, list collections and
documents, and add a note as a document, which waits for your yes. Deleting and moving
documents are hidden: they cannot be undone, and they stay on WhisperDocs' Documents page.
Extracting fields takes a JSON Schema, which is not something you say out loud, so it is hidden
too.

writegate takes several servers at once, so one `writegate.config.json` with both `tino` and
`docs` lets one conversation reach your notes and your team's documents.

## Configuration

`tino-voice.config.json`:

| Key | Default | Meaning |
|---|---|---|
| `mcp` | | The MCP server to start: `command`, `args`, `env`, `cwd`. `"writegate-mcp"` runs the writegate that comes with tino-voice. `${NAME}` in `args` and `env` takes the value from the environment. |
| `name` | `Tino` | What the assistant is called, on the page and to the model. |
| `labels` | | What the page calls each tool, `{ "search_documents": "Search the docs" }`. TINO's and WhisperDocs' tools have labels already. |
| `model` | `gemini-3.8-live` | A Gemini model that speaks the Live API. |
| `voice` | the model's | A prebuilt voice name, such as `Puck`. |
| `instructions` | | Added to the built-in instructions: who you are, how to speak. |
| `voiceConfirm` | `true` | Take a spoken yes or no as the answer to a write. |
| `voiceConfirmTools` | | Per tool, over `voiceConfirm`: `{ "vault_replace_raw": false }` takes only the buttons for that tool. The full name (`tino__vault_replace_raw`) or the bare one. |
| `answerTimeoutSeconds` | `55` | How long a write waits. MCP requests time out at 60. |
| `nonBlockingTools` | `true` | Let the model keep talking while a tool runs. Turn it off for a model that only supports blocking function calls. |
| `maxResultChars` | `12000` | Longer tool results are cut before they reach the model. |
| `host`, `port` | `127.0.0.1`, `4320` | Where the page is served. |

`writegate.config.json` says which tools are reads; every other tool is a write and waits for
approval. The [writegate README](https://github.com/FrancoCazal/writegate#mcp-proxy) has the
rest of its options.

## Tests

```bash
npm test          # parsers, the session, the server, the examples
npm run smoke     # the page in Chromium, with a fake microphone (needs Playwright)
SMOKE_AS=whisperdocs LOCALE=en-US npm run smoke
```

The session and server tests run writegate's real proxy in memory, in front of a small notes
server, with a recording stand-in for Gemini. They cover reads, a spoken yes and no, a yes said
before the question, the model's own words and typed text not counting as an answer, several
writes waiting and a reply that names one, a tool that takes the buttons, a refusal before anyone
is asked, cancellation, timeouts, audio both ways, the origin check, and a newer page taking
over. Another set runs a server that asks its own questions with a `confirm` field, as WhisperDocs
does.

The stand-in also plays the Live API's side of session resumption: `sessionResumptionUpdate`
with a handle or without one, `goAway`, and a connection that ends. The tests move a
conversation to a new connection with a write waiting, wait for a moment the session can be
resumed from, resume after the connection ended first, and end the conversation when there is
no handle or the new connection fails.

In 0.2, by hand, against the real servers on a Linux machine: through the bundled writegate, TINO
listed its 12 tools, answered a read, saved an approved source and refused a declined one;
WhisperDocs listed the 5 tools the example leaves visible, and their schemas converted for
Gemini.

The smoke script opens the built page in Chromium with a fake microphone, checks that 16 kHz
audio reaches the model in 40 ms chunks, plays a reply, and approves a save from the card.

## What is not tested

- **The real Gemini Live.** The stand-in sends the messages the Live API documents; the model's
  actual behavior, voice and latency need a key. So does session resumption: when Gemini sends
  handles, how long after `goAway` the connection ends, and how a resumed session continues.
- **Firefox and Safari.** Only Chromium runs the smoke test.
- **The smoke test on 0.3.** It needs Playwright, which was not installed where 0.3 was built.
  The numbered cards and the reconnecting status were looked at by hand in a Chromium-based
  browser, against the stand-in.
- **A spoken yes is still speech recognition.** It is the transcript of your microphone, which
  the model cannot write to, but recognition can mishear. For writes you cannot undo, set the
  tool to `false` in `voiceConfirmTools`, or turn `voiceConfirm` off.

## Documentation

- [Architecture](docs/architecture.md): the parts, the audio, a read's and a write's path, who
  approves, timeouts, and what the page and the server say to each other, with diagrams.
- [Setup](docs/setup.md): TINO, WhisperDocs, both at once, the settings worth changing, and what
  to do when something goes wrong.
- [Decisions](docs/decisions/README.md): twelve notes, from why the Live session lives in the
  server to how a spoken reply names one card among several.
- [Roadmap](docs/roadmap.md).

## License

MIT
