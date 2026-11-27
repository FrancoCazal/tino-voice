import { describe, expect, it } from "vitest";
import type { ServerEvent } from "../src/protocol.js";
import { NOTICE } from "../src/session.js";
import { callTool, say, sessionWith, speak, toolsBehindWritegate } from "./helpers.js";

const confirmations = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "confirm" ? [event.confirmation] : []));

const resolved = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "confirmed" ? [event] : []));

describe("a read", () => {
  it("answers the model with the tool's result", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("attention is all you need");
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__search", { query: "attention" }));
    await t.live.until(() => t.live.responses.length === 1);
    expect(t.live.responses[0]).toEqual({
      id: "c1",
      name: "tino__search",
      response: { output: JSON.stringify(["attention is all you need"]) },
    });
  });

  it("answers an unknown tool with an error, without calling anything", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__drop_everything", {}));
    await t.live.until(() => t.live.responses.length === 1);
    expect(t.live.responses[0]?.response).toEqual({ error: "There is no tool named tino__drop_everything." });
  });
});

describe("a write", () => {
  it("waits for a spoken yes, then runs once and tells the model", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "RAG vs fine-tuning" }));

    // The model hears at once that the write waits; nothing ran.
    await t.live.until(() => t.live.responses.length === 1);
    expect(t.live.responses[0]?.response).toMatchObject({ status: "waiting_for_confirmation" });
    const [confirmation] = confirmations(t.events);
    expect(confirmation).toMatchObject({
      args: { content: "RAG vs fine-tuning" },
      digest: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    expect(notes).toEqual([]);

    t.session.receive(speak("¿Lo guardo?"));
    t.session.receive(say("Sí, dale."));
    await t.live.until(() => t.live.texts.length === 1);
    expect(notes).toEqual(["RAG vs fine-tuning"]);
    expect(resolved(t.events)).toEqual([{ type: "confirmed", id: confirmation?.id, approved: true, by: "voice" }]);
    expect(t.live.texts[0]).toMatch(new RegExp(`^\\${NOTICE} The action tino__save_info .* finished`));
  });

  it("runs nothing when the person says no", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "draft" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("No, mejor no."));
    await t.live.until(() => t.live.texts.length === 1);
    expect(notes).toEqual([]);
    expect(t.live.texts[0]).toMatch(/did not run: Refused \(rejected_by_user\)/);
  });

  it("does not take a yes said before the question", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    // "Guardá esto, sí": the yes is part of the request, not an answer.
    t.session.receive(say("Guardá esto, sí", false));
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("does not take a yes that started before the question was asked", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    // The person starts talking before writegate's question arrives...
    t.session.receive(say("sí", false));
    await t.live.until(() => confirmations(t.events).length === 1);
    // ...and finishes after it.
    t.session.receive({ serverContent: { inputTranscription: { finished: true } } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("does not take the model's own words, or typed text, as an answer", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(speak("Sí, ya lo guardo."));
    t.session.text("sí");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("leaves an unclear answer waiting", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("Mmm, no sé, ¿qué decía la nota?"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("takes a click, by the question's id", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "clicked" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    const [confirmation] = confirmations(t.events);
    t.session.answer(confirmation?.id ?? "", true);
    await t.live.until(() => t.live.texts.length === 1);
    expect(notes).toEqual(["clicked"]);
    expect(resolved(t.events)[0]?.by).toBe("click");
  });

  it("asks only the buttons when two writes wait", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "one" }));
    t.session.receive(callTool("c2", "tino__save_info", { content: "two" }));
    await t.live.until(() => confirmations(t.events).length === 2);
    t.session.receive(say("Sí"));
    await t.live.until(() => t.live.texts.length === 1);
    expect(t.live.texts[0]).toMatch(/2 actions waiting/);
    expect(notes).toEqual([]);
    // Each card belongs to its call.
    const byArgs = Object.fromEntries(confirmations(t.events).map((c) => [String(c.args.content), c.id]));
    t.session.answer(byArgs.two ?? "", true);
    await t.live.until(() => t.live.texts.length === 2);
    expect(notes).toEqual(["two"]);
  });

  it("is refused before anyone is asked when its rules say no", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "   " }));
    await t.live.until(() => t.live.responses.length === 1);
    expect(confirmations(t.events)).toEqual([]);
    expect(String(t.live.responses[0]?.response.error)).toMatch(/^Refused \(validation_failed\).*Nothing to save/s);
    expect(notes).toEqual([]);
  });

  it("is declined when the model cancels the call", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive({ toolCallCancellation: { ids: ["c1"] } });
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ approved: false, by: "timeout" });
    expect(notes).toEqual([]);
  });

  it("is declined when nobody answers in time", async () => {
    const { tools, notes } = await toolsBehindWritegate({ answerTimeoutMs: 50 });
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ approved: false, by: "timeout" });
    expect(notes).toEqual([]);
  });

  it("answers with buttons only when voice confirmation is off", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools, { voiceConfirm: false });
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("Sí"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(notes).toEqual([]);
  });
});

describe("speech", () => {
  it("plays the model's audio and relays both transcripts", () => {
    return toolsBehindWritegate().then(({ tools }) => {
      const t = sessionWith(tools);
      t.session.receive(say("Hola", false));
      t.session.receive({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { data: Buffer.from([1, 2, 3, 4]).toString("base64"), mimeType: "audio/pcm;rate=24000" } }] },
          outputTranscription: { text: "Hola, Franco." },
        },
      });
      t.session.receive({ serverContent: { turnComplete: true } });
      expect(t.played).toEqual([Buffer.from([1, 2, 3, 4])]);
      const transcripts = t.events.filter((event) => event.type === "transcript" && event.final);
      expect(transcripts).toEqual([
        { type: "transcript", who: "user", text: "Hola", final: true },
        { type: "transcript", who: "assistant", text: "Hola, Franco.", final: true },
      ]);
    });
  });

  it("tells the page to stop playing when the person interrupts", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive({ serverContent: { interrupted: true } });
    expect(t.events).toContainEqual({ type: "interrupted" });
  });

  it("declines what waits when the page goes away", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.close();
    expect(t.live.closed).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(notes).toEqual([]);
  });
});
