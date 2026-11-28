# Architecture

tino-voice is one Node process and one page. The page does the audio; the process holds the
Gemini Live session and an MCP client, and sits between the two. Writes go through
[writegate](https://github.com/FrancoCazal/writegate)'s MCP proxy, so the knowledge base behind
it needs no code of its own, and a write runs only after the person answers.

## Components

```mermaid
flowchart TB
  subgraph page["Page, in Chrome or Edge"]
    mic["Microphone<br/>AudioWorklet, 16 kHz"]
    player["Player<br/>24 kHz"]
    card["Transcript and<br/>approval cards"]
  end

  subgraph node["tino-voice, Node"]
    http["HTTP and /ws<br/>127.0.0.1:4320"]
    session["Voice session"]
    live["Live session"]
    host["MCP client"]
  end

  gemini["Gemini Live API"]
  wg["writegate-mcp<br/>child process"]
  kb["TINO or WhisperDocs<br/>MCP server"]

  mic -- "16 kHz PCM16" --> http
  http -- "24 kHz PCM16" --> player
  http <-- "JSON events" --> card
  http <--> session
  session <--> live
  session <--> host
  live <-- "WebSocket" --> gemini
  host <-- "MCP, stdio" --> wg
  wg <-- "MCP, stdio" --> kb
```

| Part | Where | What it does |
|---|---|---|
| Server | `src/server.ts` | Serves the built page and `/config.json`, accepts `/ws` from its own origin, one conversation at a time |
| Voice session | `src/session.ts` | Routes audio, transcripts and function calls; holds the writes waiting for an answer |
| Live session | `src/gemini.ts` | Opens Gemini Live with the MCP tools as function declarations and the built-in instructions |
| MCP client | `src/tools.ts` | Starts the MCP server, lists its tools, calls them, and turns its approval questions into asks |
| Schema | `src/schema.ts` | Trims each tool's JSON Schema to the dialect Gemini's function declarations take |
| Replies | `src/confirm.ts` | Whether a spoken reply is a yes, a no or neither; reads writegate's question |
| Configuration | `src/config.ts` | `tino-voice.config.json`, checked with Zod, `${NAME}` from the environment |
| Protocol | `src/protocol.ts` | The JSON events between the page and the server |
| Page | `web/src/App.tsx`, `web/src/audio.ts` | Capture, playback, transcript, tool states, approval cards, typed text |
| Capture | `web/public/capture-worklet.js` | Low-pass filter and resampling to 16 kHz PCM16, in 640-sample chunks |

## Audio

- **Up.** The page asks for the microphone with echo cancellation, noise suppression and
  automatic gain on. An AudioWorklet filters out what is above about 7 kHz, resamples to 16 kHz
  and sends 640 samples, 40 ms, per binary frame. The server forwards each frame to Gemini as
  `audio/pcm;rate=16000`.
- **Down.** Gemini's audio parts are 24 kHz PCM16; the server sends them as binary frames and
  the page plays them back to back. When Gemini reports that the person talked over it, the
  page stops playback at once.
- **Text.** Gemini transcribes both sides (`inputAudioTranscription`, `outputAudioTranscription`);
  the server sends the transcripts to the page as they grow. Text typed into the page goes to
  Gemini as text, and is shown as the person's.

## A read

```mermaid
sequenceDiagram
  participant P as Person
  participant S as tino-voice
  participant G as Gemini Live
  participant W as writegate-mcp
  participant K as Knowledge base

  P->>S: "what did I save about pgvector?" (audio)
  S->>G: audio
  G->>S: function call tino__vault_search
  S->>W: tools/call
  W->>K: tools/call (a read passes through)
  K-->>W: result
  W-->>S: result
  S->>G: function response, cut to 12,000 characters
  G-->>S: audio and transcript
  S-->>P: plays the answer
```

Tools are declared non-blocking by default, so Gemini can keep talking while one runs.

## A write

```mermaid
sequenceDiagram
  participant P as Person
  participant S as tino-voice
  participant G as Gemini Live
  participant W as writegate-mcp
  participant K as Knowledge base

  P->>S: "save this link" (audio)
  S->>G: audio
  G->>S: function call tino__save_info
  S->>W: tools/call
  W->>W: proposal: input, digest
  W->>S: elicitation: approve? summary, arguments, digest
  S->>G: function response: waiting_for_confirmation
  S-->>P: approval card
  G-->>P: "Do I save it?" (audio)
  P->>S: "dale" (audio)
  S->>S: a yes, from the microphone,<br/>after the question, one write waiting
  S->>W: elicitation answer: approve true
  W->>K: tools/call, once
  K-->>W: result
  W-->>S: result of the original tools/call
  S->>G: "[app] The action tino__save_info that the user answered finished. Result: ..."
  G-->>P: "Saved."
```

1. **The question.** writegate turns the call into a proposal and asks through MCP form
   elicitation. The MCP client keeps that request open; the session matches the question to the
   function call with the same arguments, or the oldest write still in flight.
2. **The model is answered at once** that nothing ran yet, with an instruction to say what will
   be done in one sentence, ask, and not call the tool again
   ([0003](decisions/0003-answer-the-model-at-once-keep-the-request-open.md)).
3. **The answer.** A spoken yes or no, or a click on the card
   ([0004](decisions/0004-only-the-persons-microphone-can-approve.md),
   [0005](decisions/0005-a-strict-yes.md)). The first answer counts.
4. **The result** comes back on the original `tools/call` and reaches Gemini as a text message
   starting with `[app]`, which the instructions say comes from the app, not the person.

## Who approves

```mermaid
flowchart TD
  u["An utterance ends"] --> mic{"from the<br/>microphone?"}
  mic -->|"typed or the model's"| no1["not an answer"]
  mic --> on{"voiceConfirm<br/>on?"}
  on -->|"no"| no1
  on --> cls{"classifyReply"}
  cls -->|"neither"| wait["the write keeps waiting"]
  cls -->|"yes or no"| after{"writes asked before<br/>the utterance began"}
  after -->|"none"| no1
  after -->|"two or more"| btn["the model is told:<br/>answer with the buttons"]
  after -->|"exactly one"| ans["that write is answered"]
```

The session keeps a clock that ticks at every utterance and every question, so "save this, yes"
in the request does not answer the question that comes after it. A click answers its own card
whatever else waits.

## Timeouts

| What | How long | Then |
|---|---|---|
| A question waiting for an answer | `answerTimeoutSeconds`, 55 | Declined |
| An MCP request, on the server's side | 60 | Why the answer timeout must stay under it (at most 58) |
| A tool call, approval and execution included | 10 minutes, reset on progress | Fails |
| A function call Gemini cancels | At once | A write still waiting is declined |
| The page closes | At once | Every write still waiting is declined |

## The page and the server

| Frame | Direction | What |
|---|---|---|
| Binary | page to server | 16 kHz PCM16 from the microphone |
| Binary | server to page | 24 kHz PCM16 from Gemini |
| `status` | to page | `connecting`, `ready`, `closed`, with a reason |
| `transcript` | to page | Who, the text so far, whether it is final |
| `tool` | to page | A call's state: `running`, `waiting`, `done`, `refused`, `error`, `cancelled` |
| `confirm` / `confirmed` | to page | A write waiting, with summary, tool, arguments and digest; how it was answered |
| `interrupted` | to page | The person talked over the model: stop playback |
| `answer` | to server | A click on a card: approve or not |
| `text` | to server | Typed text |
| `audio-end` | to server | The microphone stopped |

The socket accepts upgrades on `/ws` only from the page's own origin
([0008](decisions/0008-its-own-origin-one-page-at-a-time.md)). A new page closes the previous
one's socket with "Another page took over."

## Where it runs

On the person's computer, next to the knowledge base: the MCP servers are child processes, and
the page is served on `127.0.0.1`. The Gemini key stays in the Node process
([0001](decisions/0001-the-live-session-lives-in-the-server.md)).
