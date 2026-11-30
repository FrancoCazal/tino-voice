import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerEvent } from "../src/protocol.js";
import { type Running, startServer } from "../src/server.js";
import type { LiveMessage } from "../src/session.js";
import { callTool, FakeLive, FakeModel, goAway, resumption, toolsBehindWritegate } from "./helpers.js";

const webRoot = mkdtempSync(join(tmpdir(), "tino-voice-web-"));
writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>Tino</title>");

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start() {
  const { tools, notes } = await toolsBehindWritegate();
  const live = new FakeLive();
  let deliver: (message: LiveMessage) => void = () => {};
  running = await startServer({
    config: { host: "127.0.0.1", port: 0, voiceConfirm: true, maxResultChars: 1000 },
    tools,
    webRoot,
    log: () => {},
    connectLive: async (handlers) => {
      deliver = handlers.onMessage;
      return live;
    },
  });
  return { url: running.url, live, notes, model: (message: LiveMessage) => deliver(message) };
}

function open(url: string, origin = url) {
  const socket = new WebSocket(`${url.replace("http", "ws")}/ws`, { origin });
  const events: ServerEvent[] = [];
  const audio: Buffer[] = [];
  socket.on("message", (data, isBinary) => {
    if (isBinary) audio.push(data as Buffer);
    else events.push(JSON.parse(String(data)) as ServerEvent);
  });
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 3000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { socket, events, audio, until };
}

describe("the server", () => {
  it("serves the page", async () => {
    const t = await start();
    const response = await fetch(`${t.url}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<title>Tino</title>");
    expect((await fetch(`${t.url}/../../etc/passwd`)).status).toBe(200); // the page, not the file
    expect(await (await fetch(`${t.url}/..%2f..%2fpackage.json`)).text()).not.toContain('"name"');
  });

  it("tells the page its name, labels and whether a spoken yes counts", async () => {
    const t = await start();
    const response = await fetch(`${t.url}/config.json`);
    expect(await response.json()).toEqual({ name: "Tino", labels: {}, voiceConfirm: true });
  });

  it("refuses a socket from another site", async () => {
    const t = await start();
    const client = open(t.url, "https://evil.example");
    const error = await new Promise<Error>((resolve) => client.socket.on("error", resolve));
    expect(error.message).toMatch(/403/);
  });

  it("carries a conversation: audio both ways, and a write approved on the page", async () => {
    const t = await start();
    const client = open(t.url);
    await client.until(() => client.events.some((e) => e.type === "status" && e.state === "ready"));

    client.socket.send(Buffer.from([1, 0, 2, 0]));
    await client.until(() => t.live.audio.length === 1);
    expect(t.live.audio[0]).toEqual(Buffer.from([1, 0, 2, 0]));

    t.model({
      serverContent: { modelTurn: { parts: [{ inlineData: { data: "AQIDBA==", mimeType: "audio/pcm;rate=24000" } }] } },
    });
    await client.until(() => client.audio.length === 1);
    expect(client.audio[0]).toEqual(Buffer.from([1, 2, 3, 4]));

    t.model({ toolCall: { functionCalls: [{ id: "c1", name: "tino__save_info", args: { content: "from the page" } }] } });
    await client.until(() => client.events.some((e) => e.type === "confirm"));
    const confirm = client.events.find((e) => e.type === "confirm");
    if (confirm?.type !== "confirm") throw new Error("no confirmation");
    client.socket.send(JSON.stringify({ type: "answer", id: confirm.confirmation.id, approve: true }));
    await client.until(() => t.notes.length === 1);
    expect(t.notes).toEqual(["from the page"]);
    client.socket.close();
  });

  it("keeps the page connected while the model's session moves to a new connection", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const model = new FakeModel();
    running = await startServer({
      config: { host: "127.0.0.1", port: 0, voiceConfirm: true, maxResultChars: 1000 },
      tools,
      webRoot,
      log: () => {},
      connectLive: model.connect,
    });
    const client = open(running.url);
    const states = () => client.events.flatMap((e) => (e.type === "status" ? [e.state] : []));
    await client.until(() => states().includes("ready"));
    const first = model.live;

    first.deliver(callTool("c1", "tino__save_info", { content: "across connections" }));
    await client.until(() => client.events.some((e) => e.type === "confirm"));
    first.deliver(resumption("h-1"));
    first.deliver(goAway("5s"));
    await client.until(() => states().filter((state) => state === "ready").length === 2);
    first.drop();
    expect(states()).toEqual(["connecting", "ready", "resuming", "ready"]);
    expect(model.live.handle).toBe("h-1");

    const confirm = client.events.find((e) => e.type === "confirm");
    if (confirm?.type !== "confirm") throw new Error("no confirmation");
    client.socket.send(JSON.stringify({ type: "answer", id: confirm.confirmation.id, approve: true }));
    await client.until(() => model.live.texts.length === 1);
    expect(notes).toEqual(["across connections"]);
    expect(model.live.texts[0]).toMatch(/^\[app\] The action tino__save_info .* finished/);
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    client.socket.close();
  });

  it("closes the page's socket when the model ends the session", async () => {
    const { tools } = await toolsBehindWritegate();
    const model = new FakeModel();
    running = await startServer({
      config: { host: "127.0.0.1", port: 0, voiceConfirm: true, maxResultChars: 1000 },
      tools,
      webRoot,
      log: () => {},
      connectLive: model.connect,
    });
    const client = open(running.url);
    await client.until(() => client.events.some((e) => e.type === "status" && e.state === "ready"));
    const closed = new Promise<number>((resolve) => client.socket.on("close", resolve));
    model.live.drop("Session expired");
    expect(await closed).toBe(1000);
    expect(client.events).toContainEqual({ type: "status", state: "closed", detail: "Session expired" });
  });

  it("gives the conversation to the newest page", async () => {
    const t = await start();
    const first = open(t.url);
    await first.until(() => first.events.some((e) => e.type === "status" && e.state === "ready"));
    const closed = new Promise<number>((resolve) => first.socket.on("close", resolve));
    const second = open(t.url);
    expect(await closed).toBe(4000);
    await second.until(() => second.events.some((e) => e.type === "status" && e.state === "ready"));
    second.socket.close();
  });
});
