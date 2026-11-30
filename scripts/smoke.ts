// A browser check of the page: a fake microphone, a fake model, the real
// server, writegate and a notes server. Needs Playwright with Chromium.
//
//   npx tsx scripts/smoke.ts [screenshot-dir]
//   SMOKE_AS=whisperdocs npx tsx scripts/smoke.ts [screenshot-dir]
//   LOCALE=es-AR npx tsx scripts/smoke.ts [screenshot-dir]    the page in Spanish

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/server.js";
import type { LiveMessage } from "../src/session.js";
import { FakeLive, toolsBehindWritegate } from "../test/helpers.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright") as typeof import("playwright");
const shots = process.argv[2];
const docs = process.env.SMOKE_AS === "whisperdocs";
const locale = process.env.LOCALE ?? "en-US";

const { tools, notes } = await toolsBehindWritegate({ kind: docs ? "docs" : "tino" });
const live = new FakeLive();
let model: (message: LiveMessage) => void = () => {};
const running = await startServer({
  config: { host: "127.0.0.1", port: 0, voiceConfirm: true, maxResultChars: 2000, name: docs ? "WhisperDocs" : "Tino", labels: {} },
  tools,
  webRoot: fileURLToPath(new URL("../dist/web/", import.meta.url)),
  log: () => {},
  connectLive: async (handlers) => {
    model = handlers.onMessage;
    return live;
  },
});

const browser = await chromium.launch({
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2, locale });
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
await page.goto(running.url);
if (shots) await page.screenshot({ path: `${shots}/empty.png` });

await page.getByRole("button", { name: /hablar|talking/i }).click();
const deadline = Date.now() + 5000;
while (live.audio.length < 10 && Date.now() < deadline) await page.waitForTimeout(50);
const bytes = live.audio.reduce((sum, chunk) => sum + chunk.length, 0);
console.log(`microphone: ${live.audio.length} chunks, ${bytes} bytes (${(bytes / 2 / 16000).toFixed(2)} s at 16 kHz)`);
if (live.audio.length < 10) throw new Error("no audio reached the model");
if (live.audio.some((chunk) => chunk.length !== 1280)) throw new Error("unexpected chunk size");

// The model answers in audio (a 440 Hz tone) and asks to save something.
const tone = Buffer.alloc(24000 * 2 * 0.3);
for (let i = 0; i < tone.length / 2; i += 1) tone.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 8000), i * 2);
const script = docs
  ? {
      said: "Add a note to the support docs: refunds over 500 dollars need a manager's approval.",
      reply: "Sure. I'll add it to the Support collection as a note.",
      question: "Should I add “Refunds over $500” to Support?",
      call: {
        id: "c1",
        name: "docs__ingest_document",
        args: {
          collection_id: 3,
          filename: "refunds-over-500.md",
          title: "Refunds over $500",
          content: "# Refunds over $500\n\nA refund over 500 dollars needs a manager's approval before it is issued.",
        },
      },
    }
  : {
      said: "Save what I learned today about RAG",
      reply: "Sure. I'll save it as a source in your vault.",
      question: "Should I save it with the title “RAG vs fine-tuning”?",
      call: {
        id: "c1",
        name: "tino__save_info",
        args: {
          title: "RAG vs fine-tuning",
          content: "RAG brings in context at query time; fine-tuning changes the weights. For data that changes often, RAG.",
        },
      },
    };
model({ serverContent: { inputTranscription: { text: script.said, finished: true } } });
model({
  serverContent: {
    modelTurn: { parts: [{ inlineData: { data: tone.toString("base64"), mimeType: "audio/pcm;rate=24000" } }] },
    outputTranscription: { text: script.reply },
  },
});
model({ serverContent: { turnComplete: true } });
model({ toolCall: { functionCalls: [script.call] } });
await page.getByRole("region", { name: /esperando|waiting/i }).waitFor();
model({ serverContent: { outputTranscription: { text: script.question } } });
model({ serverContent: { turnComplete: true } });
await page.waitForTimeout(400);
if (shots) await page.screenshot({ path: `${shots}/confirm.png` });

await page.getByRole("button", { name: /^(Hacerlo|Do it)$/ }).click();
while (notes.length === 0 && Date.now() < deadline + 5000) await page.waitForTimeout(50);
console.log(`saved: ${JSON.stringify(notes)}`);
await page.waitForTimeout(300);
if (shots) await page.screenshot({ path: `${shots}/done.png` });

const mobile = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, locale });
await mobile.goto(running.url);
if (shots) await mobile.screenshot({ path: `${shots}/mobile.png` });

console.log(errors.length ? `page errors:\n${errors.join("\n")}` : "no page errors");
await browser.close();
await running.close();
await tools.close();
if (notes.length !== 1 || errors.length) process.exit(1);
