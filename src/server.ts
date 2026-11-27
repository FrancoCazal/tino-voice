#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type WebSocket, WebSocketServer } from "ws";
import { type Config, loadConfig } from "./config.js";
import { connectGemini } from "./gemini.js";
import type { ClientEvent, PageConfig, ServerEvent } from "./protocol.js";
import { type LiveLike, type LiveMessage, VoiceSession } from "./session.js";
import { spawnToolHost, type ToolHost } from "./tools.js";

// tino-voice [--config tino-voice.config.json]
//
// Serves the page and a WebSocket on 127.0.0.1. One conversation at a time: a
// new page replaces the old one.

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".map": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export type ConnectLive = (handlers: {
  onMessage: (message: LiveMessage) => void;
  onClose: (reason: string) => void;
}) => Promise<LiveLike>;

export interface StartOptions {
  config: Pick<Config, "host" | "port" | "voiceConfirm" | "maxResultChars"> &
    Partial<Pick<Config, "name" | "labels">>;
  tools: ToolHost;
  connectLive: ConnectLive;
  /** The built page. */
  webRoot: string;
  log?: (message: string) => void;
}

export interface Running {
  url: string;
  server: Server;
  close(): Promise<void>;
}

function serveFile(webRoot: string, path: string): { body: Buffer; type: string } | undefined {
  const relative = normalize(decodeURIComponent(path.split("?")[0] ?? "/")).replace(/^([/\\])+/, "");
  const file = resolve(webRoot, relative || "index.html");
  if (file !== resolve(webRoot) && !file.startsWith(resolve(webRoot) + sep)) return undefined;
  const target = existsSync(file) && !file.endsWith(sep) ? file : join(webRoot, "index.html");
  try {
    return { body: readFileSync(target), type: TYPES[extname(target)] ?? "application/octet-stream" };
  } catch {
    return undefined;
  }
}

export async function startServer(options: StartOptions): Promise<Running> {
  const { config, tools, connectLive, webRoot } = options;
  const log = options.log ?? ((message: string) => process.stderr.write(`[tino-voice] ${message}\n`));

  const page: PageConfig = {
    name: config.name ?? "Tino",
    labels: config.labels ?? {},
    voiceConfirm: config.voiceConfirm,
  };

  const server = createServer((request, response) => {
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    if ((request.url ?? "").split("?")[0] === "/config.json") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(page));
      return;
    }
    const file = serveFile(webRoot, request.url ?? "/");
    if (!file) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": file.type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(file.body);
  });

  await new Promise<void>((done) => server.listen(config.port, config.host, done));
  const { port } = server.address() as AddressInfo;
  const url = `http://${config.host}:${port}`;
  // Only this page may open the socket: another site in the same browser
  // could otherwise talk to your tools, and answer for you.
  const origins = new Set([url, `http://localhost:${port}`, `http://127.0.0.1:${port}`]);

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  server.on("upgrade", (request: IncomingMessage, socket, head) => {
    const path = (request.url ?? "").split("?")[0];
    if (path !== "/ws" || !origins.has(request.headers.origin ?? "")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => sockets.emit("connection", ws, request));
  });

  let current: { socket: WebSocket; session?: VoiceSession } | undefined;

  sockets.on("connection", async (socket: WebSocket) => {
    if (current) current.socket.close(4000, "Another page took over.");
    const entry: { socket: WebSocket; session?: VoiceSession } = { socket };
    current = entry;
    const send = (event: ServerEvent) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
    };
    const play = (pcm: Buffer) => {
      if (socket.readyState === socket.OPEN) socket.send(pcm, { binary: true });
    };

    socket.on("message", (data, isBinary) => {
      const session = entry.session;
      if (!session) return;
      if (isBinary) {
        session.audio(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        return;
      }
      let event: ClientEvent;
      try {
        event = JSON.parse(String(data)) as ClientEvent;
      } catch {
        return;
      }
      if (event.type === "answer") session.answer(event.id, event.approve === true);
      else if (event.type === "text") session.text(String(event.text));
      else if (event.type === "audio-end") session.audioEnd();
    });
    socket.on("close", () => {
      entry.session?.close();
      if (current === entry) current = undefined;
    });

    send({ type: "status", state: "connecting" });
    try {
      const live = await connectLive({
        onMessage: (message) => entry.session?.receive(message),
        onClose: (reason) => {
          send({ type: "status", state: "closed", detail: reason });
          socket.close(1000, "The model closed the session.");
        },
      });
      if (socket.readyState !== socket.OPEN) {
        live.close();
        return;
      }
      entry.session = new VoiceSession({
        live,
        tools,
        send,
        play,
        voiceConfirm: config.voiceConfirm,
        maxResultChars: config.maxResultChars,
      });
      send({ type: "status", state: "ready" });
      log("conversation started");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`could not reach the model: ${message}`);
      send({ type: "error", message: `Could not reach the model: ${message}` });
      send({ type: "status", state: "closed", detail: message });
      socket.close(1011, "No model.");
    }
  });

  return {
    url,
    server,
    close: async () => {
      for (const client of sockets.clients) client.close(1001, "Shutting down.");
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

async function main() {
  const flag = process.argv.indexOf("--config");
  const path = resolve(flag === -1 ? "tino-voice.config.json" : (process.argv[flag + 1] ?? ""));
  const envFile = resolve(".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const log = (message: string) => process.stderr.write(`[tino-voice] ${message}\n`);

  const config = loadConfig(path);
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("Set GEMINI_API_KEY, in the environment or in a .env file.");

  log(`starting ${config.mcp.command} ${config.mcp.args.join(" ")}`);
  const tools = await spawnToolHost(config.mcp, { answerTimeoutMs: config.answerTimeoutSeconds * 1000 });
  log(`${tools.tools.length} tools: ${tools.tools.map((tool) => tool.name).join(", ")}`);

  // Built: dist/server/server.js next to dist/web. From source (npm run dev),
  // the page still comes from dist/web.
  const here = fileURLToPath(import.meta.url);
  const webRoot = fileURLToPath(
    new URL(here.includes(`${sep}src${sep}`) ? "../dist/web/" : "../web/", import.meta.url),
  );
  const running = await startServer({
    config,
    tools,
    webRoot,
    log,
    connectLive: (handlers) =>
      connectGemini({
        apiKey,
        model: config.model,
        name: config.name,
        tools: tools.tools,
        nonBlockingTools: config.nonBlockingTools,
        ...(config.voice ? { voice: config.voice } : {}),
        ...(config.instructions ? { instructions: config.instructions } : {}),
        ...handlers,
      }),
  });
  log(`open ${running.url}`);

  const shutdown = async () => {
    await running.close();
    await tools.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error: unknown) => {
    process.stderr.write(`[tino-voice] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
