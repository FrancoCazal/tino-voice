# Setup

From a clone to a conversation with TINO, then WhisperDocs, both at once, and what to do when
something goes wrong.

## 1. What you need

- Node 22 or later.
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey), for a model that
  speaks the Live API.
- Chrome or Edge, a microphone, and headphones if you have them.
- The knowledge base: for TINO, [uv](https://docs.astral.sh/uv/) and a clone of
  [SecondBrain](https://github.com/FrancoCazal/SecondBrain); for WhisperDocs, Docker and its
  stack.

## 2. Build

```bash
git clone https://github.com/FrancoCazal/tino-voice.git
cd tino-voice
npm ci
npm run build
```

`npm test` runs every test with a stand-in for Gemini; it needs no key.

## 3. With TINO

Copy the two files of `examples/tino` next to `package.json`, and set the path to SecondBrain
in `writegate.config.json`:

```json
"args": ["run", "--directory", "C:/path/to/SecondBrain", "tino"]
```

That file marks TINO's eight reads; its other four tools, the ones that save or change notes,
wait for your yes.

Put the key in `.env`, next to `package.json`:

```
GEMINI_API_KEY=...
```

Start it:

```bash
npm start
```

```
[tino-voice] starting writegate-mcp --config writegate.config.json
[writegate] connected to tino
...
[tino-voice] 12 tools: ...
[tino-voice] open http://127.0.0.1:4320
```

Open that address, allow the microphone, and talk. Ask it to save something: a card appears,
the model asks out loud, and "sí" or "dale" saves it. The buttons on the card work too.

## With WhisperDocs

Start WhisperDocs' stack (`docker compose up` in its folder), copy the two files of
`examples/whisperdocs` next to `package.json`, and set the path to its compose file:

```json
"args": ["compose", "-f", "C:/path/to/WhisperDocs/docker-compose.yml", "exec", "-T", "api", "python", "-m", "app.mcp"]
```

By voice: search, WhisperDocs' own cited answer, collections, documents, and adding a dictated
note as a document, which waits for your yes. Delete, move and field extraction are hidden.

## Both at once

writegate takes several upstreams. Put both under `upstreams` in one `writegate.config.json`,
`tino` and `docs`, each with its own `tools`. Their tools appear as `tino__...` and `docs__...`,
and one conversation reaches your notes and the team's documents. Say in `instructions` which
one to search for what.

## Settings worth changing

In `tino-voice.config.json`:

| Setting | When |
|---|---|
| `voice` | A prebuilt voice, such as `Puck`, instead of the model's default |
| `name` | What the assistant is called, on the page and to the model |
| `instructions` | Who you are, how it should speak, which tool to prefer |
| `voiceConfirm: false` | Only the buttons approve; for knowledge bases with writes you cannot undo |
| `nonBlockingTools: false` | For a model that only supports blocking function calls |
| `port` | When 4320 is taken |

`npm start -- --config path/to/file.json` uses another configuration.

## The smoke test

With Playwright installed, the smoke script opens the built page in Chromium with a fake
microphone, checks the audio that reaches the stand-in model, plays a reply and approves a save:

```bash
npm run smoke
SMOKE_AS=whisperdocs LOCALE=en-US npm run smoke
```

## When something goes wrong

| What you see | Why | What to do |
|---|---|---|
| `Set GEMINI_API_KEY, in the environment or in a .env file.` | No key | Add it to `.env` next to `package.json`, or the environment |
| `Invalid configuration:` and a list | A wrong key or value in `tino-voice.config.json` | Fix each line listed |
| `The environment variable X is not set.` | A `${X}` in `args` or `env` | Set it |
| `listen EADDRINUSE` | Port 4320 is taken | Set `port` |
| The MCP server does not start | The path to SecondBrain or the compose file, `uv` missing, or WhisperDocs' stack not running | Check the path in `writegate.config.json`; run the same command by hand |
| `Could not reach the model: ...` on the page | A wrong key, or a model that does not speak the Live API | Check the key; set `model` to a Live model |
| The page loads but never connects | It was opened at an address other than `127.0.0.1` or `localhost` with this port | Open `http://127.0.0.1:4320` on the same computer |
| `Another page took over.` | A newer tab connected | Use the newest tab; one conversation runs at a time |
| A save runs without a card | The tool is marked `read` in `writegate.config.json` | Remove it from the reads |
| Your yes does nothing | Said in the same sentence as the request, more than eight words, with a doubt in it, or two writes waiting | Say just "sí" after the question, or use the buttons |
| A write was declined by itself | Nobody answered in 55 seconds, the model cancelled the call, or the page closed | Ask again: it is a new proposal |
| The model says a save is done before the card is answered | It ignored its instructions | The card is what counts: nothing runs before your answer |
| The model's own voice seems to answer | The speakers feed the microphone | Headphones; or `voiceConfirm: false` |
