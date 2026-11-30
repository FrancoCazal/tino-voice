import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// The MCP side: one client, connected to writegate-mcp (or any MCP server).
// When a write needs approval, the server asks through form elicitation, and
// the request waits here until the person answers.

export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface ToolOutcome {
  ok: boolean;
  /** The tool's text content, joined. */
  text: string;
}

/** A question from the server, waiting for the person. */
export interface Ask {
  id: string;
  message: string;
  /** Answers it. Only the first answer counts. */
  answer(approve: boolean, by: "voice" | "click" | "timeout"): boolean;
  readonly settled: boolean;
}

export interface ToolHost {
  readonly tools: ToolInfo[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  /** Called with each approval request the server sends. Returns a function
   *  that stops the calls. */
  onAsk(listener: (ask: Ask) => void): () => void;
  /** Called when a request is answered, by anyone. */
  onAnswered(listener: AnsweredListener): () => void;
  close(): Promise<void>;
}

export interface ToolHostOptions {
  /** How long a question waits for an answer before it is declined. It must
   *  end before the server stops waiting: MCP requests time out at 60 s. */
  answerTimeoutMs?: number;
  /** How long a tool call may run, approval and execution included. */
  callTimeoutMs?: number;
}

type Transport = Parameters<Client["connect"]>[0];

/**
 * Where a yes or a no goes in the server's form: the name of its one boolean
 * field (writegate asks `approve`, WhisperDocs `confirm`), `null` for a form
 * with no fields, and `undefined` for a form that asks for anything else.
 */
export function yesNoField(schema: unknown): string | null | undefined {
  if (typeof schema !== "object" || schema === null) return null;
  const properties = (schema as { properties?: unknown }).properties;
  if (typeof properties !== "object" || properties === null) return null;
  const entries = Object.entries(properties as Record<string, { type?: unknown }>);
  if (entries.length === 0) return null;
  const [entry] = entries;
  if (entries.length === 1 && entry && entry[1]?.type === "boolean") return entry[0];
  return undefined;
}
type AnsweredListener = (ask: Ask, approved: boolean, by: "voice" | "click" | "timeout") => void;

function subscribe<T>(list: T[], listener: T): () => void {
  list.push(listener);
  return () => {
    const index = list.indexOf(listener);
    if (index !== -1) list.splice(index, 1);
  };
}

export async function connectToolHost(
  transport: Transport,
  options: ToolHostOptions = {},
): Promise<ToolHost> {
  const { answerTimeoutMs = 55_000, callTimeoutMs = 10 * 60_000 } = options;
  const askListeners: ((ask: Ask) => void)[] = [];
  const answeredListeners: AnsweredListener[] = [];

  const client = new Client(
    { name: "tino-voice", version: "0.3.0" },
    { capabilities: { elicitation: { form: {} } } },
  );

  client.setRequestHandler("elicitation/create", (request) => {
    const params = request.params as { message?: unknown; mode?: unknown; requestedSchema?: unknown };
    const field = params.mode === "url" ? undefined : yesNoField(params.requestedSchema);
    // A form that asks for more than a yes or a no is not one a voice or a
    // button can fill: it is declined, and nothing is shown.
    if (field === undefined) return Promise.resolve({ action: "decline" as const });
    const message = typeof params.message === "string" ? params.message : "";
    return new Promise((resolve) => {
      let settled = false;
      const ask: Ask = {
        id: randomUUID(),
        message,
        get settled() {
          return settled;
        },
        answer(approve, by) {
          if (settled) return false;
          settled = true;
          clearTimeout(timer);
          for (const listener of [...answeredListeners]) listener(ask, approve, by);
          if (field === null) resolve({ action: approve ? "accept" : "decline" });
          else resolve({ action: "accept", content: { [field]: approve } });
          return true;
        },
      };
      const timer = setTimeout(() => ask.answer(false, "timeout"), answerTimeoutMs);
      for (const listener of [...askListeners]) listener(ask);
    });
  });

  await client.connect(transport);

  const tools: ToolInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor === undefined ? {} : { cursor });
    for (const tool of page.tools) {
      tools.push({ name: tool.name, description: tool.description ?? "", inputSchema: tool.inputSchema });
    }
    cursor = page.nextCursor;
  } while (cursor);

  return {
    tools,
    async call(name, args) {
      try {
        const result = await client.callTool(
          { name, arguments: args },
          { timeout: callTimeoutMs, resetTimeoutOnProgress: true },
        );
        const content = Array.isArray(result.content) ? result.content : [];
        const text = content
          .map((block) => (block.type === "text" ? block.text : `[${block.type}]`))
          .join("\n");
        return { ok: result.isError !== true, text };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      }
    },
    onAsk: (listener) => subscribe(askListeners, listener),
    onAnswered: (listener) => subscribe(answeredListeners, listener),
    close: () => client.close(),
  };
}

export interface ServerCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string | undefined;
}

/** "writegate-mcp" runs the writegate that comes with tino-voice, on this
 *  Node. Any other command runs as it is. */
export function resolveCommand(server: ServerCommand): { command: string; args: string[] } {
  if (server.command !== "writegate-mcp") return { command: server.command, args: server.args };
  const entry = fileURLToPath(import.meta.resolve("writegate/mcp"));
  return { command: process.execPath, args: [join(dirname(entry), "cli.js"), ...server.args] };
}

/** Starts the MCP server as a child process and connects to it. */
export function spawnToolHost(server: ServerCommand, options?: ToolHostOptions): Promise<ToolHost> {
  const { command, args } = resolveCommand(server);
  const transport = new StdioClientTransport({
    command,
    args,
    env: { ...getDefaultEnvironment(), ...server.env },
    stderr: "inherit",
    ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
  });
  return connectToolHost(transport, options);
}
