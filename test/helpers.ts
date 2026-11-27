import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { createMcpProxy } from "writegate/mcp";
import { z } from "zod";
import type { ServerEvent } from "../src/protocol.js";
import { type LiveLike, type LiveMessage, VoiceSession } from "../src/session.js";
import { connectToolHost, type ToolHost } from "../src/tools.js";

/** A notes server, as TINO is: reads, and a write that takes a while. */
export async function notesServer() {
  const notes: string[] = [];
  const server = new McpServer({ name: "notes", version: "1" });
  server.registerTool(
    "search",
    { description: "Search notes", inputSchema: z.object({ query: z.string() }) },
    async ({ query }) => ({
      content: [{ type: "text", text: JSON.stringify(notes.filter((note) => note.includes(query))) }],
    }),
  );
  server.registerTool(
    "save_info",
    {
      description: "Save a source",
      inputSchema: z.object({ content: z.string(), title: z.string().optional() }),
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
  return { notes, client };
}

/** writegate's proxy in front of the notes server, and tino-voice's tool host
 *  in front of the proxy: what runs in production, without the processes. */
export async function toolsBehindWritegate(options: { answerTimeoutMs?: number } = {}) {
  const up = await notesServer();
  const proxy = await createMcpProxy({
    actor: "franco",
    upstreams: [
      {
        name: "tino",
        client: up.client,
        tools: {
          search: "read",
          save_info: {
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
