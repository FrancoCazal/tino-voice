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
    const t = await sessionWith(tools);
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
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__drop_everything", {}));
    await t.live.until(() => t.live.responses.length === 1);
    expect(t.live.responses[0]?.response).toEqual({ error: "There is no tool named tino__drop_everything." });
  });
});

describe("a write", () => {
  it("waits for a spoken yes, then runs once and tells the model", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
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
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "draft" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("No, mejor no."));
    await t.live.until(() => t.live.texts.length === 1);
    expect(notes).toEqual([]);
    expect(t.live.texts[0]).toMatch(/did not run: Refused \(rejected_by_user\)/);
  });

  it("does not take a yes said before the question", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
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
    const t = await sessionWith(tools);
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
    const t = await sessionWith(tools);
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
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("Mmm, no sé, ¿qué decía la nota?"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("takes a click, by the question's id", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "clicked" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    const [confirmation] = confirmations(t.events);
    t.session.answer(confirmation?.id ?? "", true);
    await t.live.until(() => t.live.texts.length === 1);
    expect(notes).toEqual(["clicked"]);
    expect(resolved(t.events)[0]?.by).toBe("click");
  });

  it("answers neither of two writes with a plain yes", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "one" }));
    t.session.receive(callTool("c2", "tino__save_info", { content: "two" }));
    await t.live.until(() => confirmations(t.events).length === 2);
    t.session.receive(say("Sí"));
    await t.live.until(() => t.live.texts.length === 1);
    expect(t.live.texts[0]).toMatch(/^\[app\] Actions 1 and 2 are waiting\. .*names one by its number/);
    expect(notes).toEqual([]);
    // Each card belongs to its call.
    const byArgs = Object.fromEntries(confirmations(t.events).map((c) => [String(c.args.content), c.id]));
    t.session.answer(byArgs.two ?? "", true);
    await t.live.until(() => t.live.texts.length === 2);
    expect(notes).toEqual(["two"]);
  });

  it("is refused before anyone is asked when its rules say no", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "   " }));
    await t.live.until(() => t.live.responses.length === 1);
    expect(confirmations(t.events)).toEqual([]);
    expect(String(t.live.responses[0]?.response.error)).toMatch(/^Refused \(validation_failed\).*Nothing to save/s);
    expect(notes).toEqual([]);
  });

  it("is declined when the model cancels the call", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive({ toolCallCancellation: { ids: ["c1"] } });
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ approved: false, by: "timeout" });
    expect(notes).toEqual([]);
  });

  it("is declined when nobody answers in time", async () => {
    const { tools, notes } = await toolsBehindWritegate({ answerTimeoutMs: 50 });
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ approved: false, by: "timeout" });
    expect(notes).toEqual([]);
  });

  it("answers with buttons only when voice confirmation is off", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools, { voiceConfirm: false });
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("Sí"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(notes).toEqual([]);
  });
});

describe("speech", () => {
  it("plays the model's audio and relays both transcripts", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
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

  it("tells the page to stop playing when the person interrupts", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive({ serverContent: { interrupted: true } });
    expect(t.events).toContainEqual({ type: "interrupted" });
  });

  it("declines what waits when the page goes away", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.close();
    expect(t.live.closed).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(notes).toEqual([]);
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("several writes waiting", () => {
  async function twoWaiting(options: Parameters<typeof sessionWith>[1] = {}) {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("old");
    const t = await sessionWith(tools, options);
    t.session.receive(callTool("c1", "tino__save_info", { content: "one" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(callTool("c2", "tino__save_info", { content: "two" }));
    await t.live.until(() => confirmations(t.events).length === 2);
    return { t, notes };
  }

  it("numbers the cards, and tells the model each one's number", async () => {
    const { t } = await twoWaiting();
    expect(confirmations(t.events).map((c) => [c.args.content, c.number, c.voice])).toEqual([
      ["one", 1, true],
      ["two", 2, true],
    ]);
    expect(t.live.responses.map((r) => r.response.card)).toEqual([1, 2]);
    expect(String(t.live.responses[0]?.response.message)).not.toMatch(/on screen/);
    expect(String(t.live.responses[1]?.response.message)).toMatch(/It is number 2 on screen/);
  });

  it("answers the card a reply names, then the one left with a plain yes", async () => {
    const { t, notes } = await twoWaiting();
    t.session.receive(say("The second one, yes."));
    await t.live.until(() => notes.length === 2);
    expect(notes).toEqual(["old", "two"]);
    t.session.receive(say("Yes"));
    await t.live.until(() => notes.length === 3);
    expect(notes).toEqual(["old", "two", "one"]);
    expect(resolved(t.events).map((event) => [event.id, event.by])).toEqual([
      [confirmations(t.events)[1]?.id, "voice"],
      [confirmations(t.events)[0]?.id, "voice"],
    ]);
  });

  it("takes a spoken no for the card named, and Spanish names too", async () => {
    const { t, notes } = await twoWaiting();
    t.session.receive(say("La primera, no."));
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ id: confirmations(t.events)[0]?.id, approved: false, by: "voice" });
    t.session.receive(say("Sí, la dos."));
    await t.live.until(() => notes.length === 2);
    expect(notes).toEqual(["old", "two"]);
  });

  it("answers the last card when the reply says so", async () => {
    const { t, notes } = await twoWaiting();
    t.session.receive(say("The last one, yes"));
    await t.live.until(() => notes.length === 2);
    expect(notes).toEqual(["old", "two"]);
  });

  it("answers none when the reply names two cards, or one that is not waiting", async () => {
    const { t, notes } = await twoWaiting();
    t.session.receive(say("First yes, second no"));
    t.session.receive(say("The third one, yes"));
    await t.live.until(() => t.live.texts.length === 2);
    for (const text of t.live.texts) expect(text).toMatch(/^\[app\] That answer did not name one of the actions waiting \(1 and 2\)/);
    await settle();
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual(["old"]);
  });

  it("does not let a reply begun before a card was asked answer it", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "tino__save_info", { content: "one" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    // "The second one, yes" begins while the second write is being called.
    t.session.receive(say("The second one, yes", false));
    t.session.receive(callTool("c2", "tino__save_info", { content: "two" }));
    await t.live.until(() => confirmations(t.events).length === 2);
    await settle();
    expect(resolved(t.events)).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("gives a new card the lowest number free", async () => {
    const { t } = await twoWaiting();
    t.session.answer(confirmations(t.events)[0]?.id ?? "", false);
    await t.live.until(() => resolved(t.events).length === 1);
    t.session.receive(callTool("c3", "tino__save_info", { content: "three" }));
    await t.live.until(() => confirmations(t.events).length === 3);
    expect(confirmations(t.events)[2]).toMatchObject({ number: 1, args: { content: "three" } });
  });
});

describe("voice approval per tool", () => {
  it("takes only the buttons for a tool set to false, and tells the model once", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("old");
    const t = await sessionWith(tools, { voiceConfirmTools: { vault_replace_raw: false } });
    t.session.receive(callTool("c1", "tino__vault_replace_raw", { index: 0, content: "new" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    const [card] = confirmations(t.events);
    expect(card).toMatchObject({ number: 1, voice: false });
    expect(String(t.live.responses[0]?.response.message)).toMatch(/answer with the buttons on screen/);

    t.session.receive(say("Yes"));
    t.session.receive(say("Yes, go ahead"));
    await t.live.until(() => t.live.texts.length === 1);
    await settle();
    expect(t.live.texts).toEqual([
      "[app] Action 1, tino__vault_replace_raw, takes the buttons on screen: a spoken answer does not count for it.",
    ]);
    expect(notes).toEqual(["old"]);

    t.session.answer(card?.id ?? "", true);
    await t.live.until(() => t.live.texts.length === 2);
    expect(notes).toEqual(["new"]);
  });

  it("still takes a spoken yes for the other tools", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools, { voiceConfirmTools: { vault_replace_raw: false } });
    t.session.receive(callTool("c1", "tino__save_info", { content: "saved by voice" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    expect(confirmations(t.events)[0]?.voice).toBe(true);
    t.session.receive(say("Yes"));
    await t.live.until(() => notes.length === 1);
    expect(notes).toEqual(["saved by voice"]);
  });

  it("lets one tool take a spoken yes while the rest take the buttons", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("old");
    const t = await sessionWith(tools, { voiceConfirm: false, voiceConfirmTools: { tino__save_info: true } });
    t.session.receive(callTool("c1", "tino__save_info", { content: "saved" }));
    t.session.receive(callTool("c2", "tino__vault_replace_raw", { index: 0, content: "replaced" }));
    await t.live.until(() => confirmations(t.events).length === 2);
    const byTool = Object.fromEntries(confirmations(t.events).map((c) => [c.tool, c]));
    expect(byTool.tino__save_info?.voice).toBe(true);
    expect(byTool.tino__vault_replace_raw?.voice).toBe(false);

    t.session.receive(say(`Number ${byTool.tino__vault_replace_raw?.number}, yes`));
    await t.live.until(() => t.live.texts.length === 1);
    expect(t.live.texts[0]).toMatch(/takes the buttons on screen/);
    t.session.receive(say(`Number ${byTool.tino__save_info?.number}, yes`));
    await t.live.until(() => notes.includes("saved"));
    expect(notes).toEqual(["old", "saved"]);
  });

  it("prefers a tool's full name over its bare name", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools, { voiceConfirmTools: { save_info: false, tino__save_info: true } });
    t.session.receive(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    expect(confirmations(t.events)[0]?.voice).toBe(true);
  });
});
