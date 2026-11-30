import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { createMcpProxy } from "writegate/mcp";
import { z } from "zod";
import type { ServerEvent } from "../src/protocol.js";
import {
  type ConnectLive,
  type LiveHandlers,
  type LiveLike,
  type LiveMessage,
  type SessionOptions,
  VoiceSession,
} from "../src/session.js";
import { connectToolHost, type ToolHost } from "../src/tools.js";

/** A notes server: TINO's names, or WhisperDocs' with `docs`. Besides the
 *  search and the save, a write that replaces a note. */
export async function notesServer(kind: "tino" | "docs" = "tino") {
  const notes: string[] = [];
  const search = kind === "tino" ? "search" : "search_documents";
  const save = kind === "tino" ? "save_info" : "ingest_document";
  const replace = kind === "tino" ? "vault_replace_raw" : "replace_document";
  const server = new McpServer({ name: "notes", version: "1" });
  server.registerTool(
    search,
    { description: "Search notes", inputSchema: z.object({ query: z.string() }) },
    async ({ query }) => ({
      content: [{ type: "text", text: JSON.stringify(notes.filter((note) => note.includes(query))) }],
    }),
  );
  server.registerTool(
    save,
    {
      description: "Save a source",
      inputSchema: z.object({
        content: z.string(),
        title: z.string().optional(),
        filename: z.string().optional(),
        collection_id: z.number().optional(),
      }),
    },
    async ({ content }) => {
      if (content.length > 200) return { content: [{ type: "text", text: "too long" }], isError: true };
      notes.push(content);
      return { content: [{ type: "text", text: JSON.stringify({ saved_at: `raw/${notes.length}.md` }) }] };
    },
  );
  server.registerTool(
    replace,
    {
      description: "Replace a note's content",
      inputSchema: z.object({ index: z.number(), content: z.string() }),
    },
    async ({ index, content }) => {
      notes[index] = content;
      return { content: [{ type: "text", text: "replaced" }] };
    },
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "writegate", version: "1" });
  await client.connect(clientSide);
  return { notes, client, search, save, replace };
}

/** writegate's proxy in front of the notes server, and tino-voice's tool host
 *  in front of the proxy: what runs in production, without the processes. */
export async function toolsBehindWritegate(options: { answerTimeoutMs?: number; kind?: "tino" | "docs" } = {}) {
  const kind = options.kind ?? "tino";
  const up = await notesServer(kind);
  const proxy = await createMcpProxy({
    actor: "franco",
    upstreams: [
      {
        name: kind,
        client: up.client,
        tools: {
          [up.search]: "read",
          [up.replace]: "write",
          [up.save]: {
            kind: "write",
            validate: (args: Record<string, unknown>) =>
              String(args.content ?? "").trim() === ""
                ? [{ code: "empty", message: "Nothing to save." }]
                : [],
          },
        },
      },
    ],
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await proxy.server.connect(serverSide);
  const tools = await connectToolHost(clientSide, options);
  return { notes: up.notes, tools, proxy };
}

/** A Live connection that records what it was sent. With handlers, it can
 *  also play the model's side: deliver messages, and end the connection. */
export class FakeLive implements LiveLike {
  audio: Buffer[] = [];
  texts: string[] = [];
  responses: { id: string; name: string; response: Record<string, unknown> }[] = [];
  ended = 0;
  closed = false;
  private waiters: (() => void)[] = [];

  constructor(
    /** The handle it resumed a session from; none for a new session. */
    readonly handle?: string,
    private readonly handlers?: LiveHandlers,
  ) {}

  /** A message from the model on this connection. */
  deliver(message: LiveMessage) {
    this.handlers?.onMessage(message);
  }

  /** The model's side ends this connection, as the Live API does when the
   *  time a goAway announced runs out. */
  drop(reason = "The connection was aborted.") {
    if (this.closed) return;
    this.closed = true;
    this.handlers?.onClose(reason);
  }

  sendAudio(pcm16: Buffer) {
    this.audio.push(pcm16);
  }
  endAudio() {
    this.ended += 1;
  }
  sendText(text: string) {
    this.texts.push(text);
    this.wake();
  }
  sendToolResponse(responses: { id: string; name: string; response: Record<string, unknown> }[]) {
    this.responses.push(...responses);
    this.wake();
  }
  /** Closing from this side reports the close too, as a WebSocket does. */
  close() {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.handlers?.onClose("closed (1000)"));
  }

  private wake() {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  /** Resolves once `check` holds. */
  async until(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("timed out waiting");
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 20);
      });
    }
  }
}

/**
 * The Live API, standing in for Gemini: each connection is a FakeLive, the
 * first for a new session, the next ones resuming from the handle they were
 * given. `failNext` makes the next connection fail to open.
 */
export class FakeModel {
  lives: FakeLive[] = [];
  failNext = false;

  connect: ConnectLive = async (handlers, handle) => {
    await Promise.resolve();
    if (this.failNext) {
      this.failNext = false;
      throw new Error("The model is unavailable.");
    }
    const live = new FakeLive(handle, handlers);
    this.lives.push(live);
    return live;
  };

  /** The newest connection. */
  get live(): FakeLive {
    const live = this.lives.at(-1);
    if (!live) throw new Error("no connection yet");
    return live;
  }
}

type SessionWithOptions = Pick<SessionOptions, "voiceConfirm" | "voiceConfirmTools">;

export async function sessionWith(tools: ToolHost, options: SessionWithOptions = {}) {
  const model = new FakeModel();
  const events: ServerEvent[] = [];
  const played: Buffer[] = [];
  const logs: string[] = [];
  const ends: string[] = [];
  const session = new VoiceSession({
    connect: model.connect,
    tools,
    send: (event) => events.push(event),
    play: (pcm) => played.push(pcm),
    log: (message) => logs.push(message),
    onEnd: (reason) => ends.push(reason),
    ...options,
  });
  await session.start();
  return { live: model.live, model, events, played, logs, ends, session };
}

export const say = (text: string, finished = true): LiveMessage => ({
  serverContent: { inputTranscription: { text, finished } },
});

/** The Live API's notice that it will end the connection: `timeLeft` is a
 *  protobuf Duration, such as "10s". */
export const goAway = (timeLeft = "10s"): LiveMessage => ({ goAway: { timeLeft } });

/** A handle the session can be resumed from; without one, a moment it
 *  cannot be, as while the model runs a function call or generates. */
export const resumption = (newHandle?: string): LiveMessage => ({
  sessionResumptionUpdate: newHandle ? { newHandle, resumable: true } : { newHandle: "", resumable: false },
});

export const callTool = (id: string, name: string, args: Record<string, unknown>): LiveMessage => ({
  toolCall: { functionCalls: [{ id, name, args }] },
});

export const speak = (text: string): LiveMessage => ({
  serverContent: { outputTranscription: { text } },
});

/** A server that asks its own questions, as WhisperDocs does: a `confirm`
 *  field instead of writegate's `approve`, straight to tino-voice. */
export async function selfConfirmingServer() {
  const documents = new Map([[3, "Manual"]]);
  const server = new McpServer({ name: "docs", version: "1" });
  server.registerTool(
    "delete_document",
    { description: "Delete a document, after the user confirms it", inputSchema: z.object({ document_id: z.number() }) },
    async ({ document_id }, ctx) => {
      const answer = await ctx.mcpReq.elicitInput({
        mode: "form",
        message: `Delete "${documents.get(document_id)}" (document ${document_id}) from the collection "Support"? It cannot be undone.`,
        requestedSchema: {
          type: "object",
          properties: { confirm: { type: "boolean", title: "Go ahead" } },
          required: ["confirm"],
        },
      });
      const confirmed = answer.action === "accept" && answer.content?.confirm === true;
      if (confirmed) documents.delete(document_id);
      return { content: [{ type: "text", text: confirmed ? "deleted" : `Nothing was deleted: ${answer.action}` }] };
    },
  );
  server.registerTool("survey", { description: "Asks for two things", inputSchema: z.object({}) }, async (_args, ctx) => {
    const answer = await ctx.mcpReq.elicitInput({
      mode: "form",
      message: "Your name and age?",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" }, age: { type: "number" } },
      },
    });
    return { content: [{ type: "text", text: answer.action }] };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const tools = await connectToolHost(clientSide);
  return { documents, tools };
}
