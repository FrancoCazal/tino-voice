import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { createMcpProxy } from "writegate/mcp";
import { z } from "zod";
import type { ServerEvent } from "../src/protocol.js";
import { type LiveLike, type LiveMessage, VoiceSession } from "../src/session.js";
import { connectToolHost, type ToolHost } from "../src/tools.js";

/** A notes server: TINO's names, or WhisperDocs' with `docs`. */
export async function notesServer(kind: "tino" | "docs" = "tino") {
  const notes: string[] = [];
  const search = kind === "tino" ? "search" : "search_documents";
  const save = kind === "tino" ? "save_info" : "ingest_document";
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
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "writegate", version: "1" });
  await client.connect(clientSide);
  return { notes, client, search, save };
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

/** A Live session that records what it was sent. */
export class FakeLive implements LiveLike {
  audio: Buffer[] = [];
  texts: string[] = [];
  responses: { id: string; name: string; response: Record<string, unknown> }[] = [];
  ended = 0;
  closed = false;
  private waiters: (() => void)[] = [];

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
  close() {
    this.closed = true;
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

export function sessionWith(tools: ToolHost, options: { voiceConfirm?: boolean } = {}) {
  const live = new FakeLive();
  const events: ServerEvent[] = [];
  const played: Buffer[] = [];
  const session = new VoiceSession({
    live,
    tools,
    send: (event) => events.push(event),
    play: (pcm) => played.push(pcm),
    ...options,
  });
  return { live, events, played, session };
}

export const say = (text: string, finished = true): LiveMessage => ({
  serverContent: { inputTranscription: { text, finished } },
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
