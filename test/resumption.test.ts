import { describe, expect, it } from "vitest";
import type { ServerEvent } from "../src/protocol.js";
import { callTool, goAway, resumption, say, sessionWith, speak, toolsBehindWritegate } from "./helpers.js";

const confirmations = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "confirm" ? [event.confirmation] : []));

const resolved = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "confirmed" ? [event] : []));

const statuses = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "status" ? [event.state] : []));

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("session resumption", () => {
  it("moves to a new connection after goAway, resuming from the last handle", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    const first = t.live;
    first.deliver(resumption("h-1"));
    first.deliver(resumption("h-2"));
    first.deliver(goAway("10s"));
    await first.until(() => statuses(t.events).includes("ready"));

    const second = t.model.live;
    expect(t.model.lives).toHaveLength(2);
    expect(first.handle).toBeUndefined();
    expect(second.handle).toBe("h-2");
    expect(first.closed).toBe(true);
    expect(statuses(t.events)).toEqual(["resuming", "ready"]);
    expect(t.logs).toContain("the model ends this connection in 10s");

    // What the page sends goes to the new connection.
    t.session.audio(Buffer.from([1, 0]));
    t.session.text("What did I save today?");
    expect(second.audio).toEqual([Buffer.from([1, 0])]);
    expect(second.texts).toEqual(["What did I save today?"]);
    expect(first.audio).toEqual([]);

    // The old connection is not heard any more.
    first.deliver(say("Hello from the old connection"));
    expect(t.events.some((event) => event.type === "transcript" && event.text.includes("old connection"))).toBe(false);
    expect(t.ends).toEqual([]);
  });

  it("keeps a write waiting, and a yes heard on the new connection answers it", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    const first = t.live;
    first.deliver(callTool("c1", "tino__save_info", { content: "kept across" }));
    await first.until(() => first.responses.length === 1);
    expect(first.responses[0]?.response).toMatchObject({ status: "waiting_for_confirmation" });

    first.deliver(resumption("h-1"));
    first.deliver(goAway());
    await first.until(() => statuses(t.events).includes("ready"));
    const second = t.model.live;
    expect(second.handle).toBe("h-1");
    first.drop();
    expect(resolved(t.events)).toEqual([]);

    second.deliver(speak("Should I save it?"));
    second.deliver(say("Yes."));
    await second.until(() => second.texts.length === 1);
    expect(notes).toEqual(["kept across"]);
    expect(resolved(t.events)).toEqual([
      { type: "confirmed", id: confirmations(t.events)[0]?.id, approved: true, by: "voice" },
    ]);
    expect(second.texts[0]).toMatch(/^\[app\] The action tino__save_info .* finished/);
    expect(first.texts).toEqual([]);
  });

  it("waits for a moment it can resume from: not while a call runs", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("attention is all you need");
    const t = await sessionWith(tools);
    const first = t.live;
    first.deliver(resumption("h-1"));
    first.deliver(callTool("c1", "tino__search", { query: "attention" }));
    first.deliver(goAway());
    await settle();
    expect(t.model.lives).toHaveLength(1);

    // The read is answered on the connection that asked for it.
    await first.until(() => first.responses.length === 1);
    expect(first.responses[0]?.id).toBe("c1");
    first.deliver(resumption());
    await settle();
    expect(t.model.lives).toHaveLength(1);

    first.deliver(resumption("h-2"));
    await first.until(() => t.model.lives.length === 2);
    expect(t.model.live.handle).toBe("h-2");
  });

  it("resumes from the last handle when the connection ends first, answering its open calls as messages", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    notes.push("attention is all you need");
    const t = await sessionWith(tools);
    const first = t.live;
    first.deliver(resumption("h-1"));
    first.deliver(callTool("c1", "tino__search", { query: "attention" }));
    first.deliver(goAway());
    first.drop();
    await first.until(() => statuses(t.events).includes("ready"));

    const second = t.model.live;
    expect(second.handle).toBe("h-1");
    await second.until(() => second.texts.length === 1);
    expect(second.texts[0]).toBe(
      `[app] tino__search, called before the connection was renewed, responded: ${JSON.stringify({
        output: JSON.stringify(["attention is all you need"]),
      })}`,
    );
    expect(first.responses).toEqual([]);
    expect(second.responses).toEqual([]);
    expect(t.ends).toEqual([]);
  });

  it("holds what is said to the model while the new connection opens", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    const first = t.live;
    first.deliver(resumption("h-1"));
    first.deliver(goAway());
    t.session.text("Are you there?");
    t.session.audio(Buffer.from([1, 0]));
    await first.until(() => statuses(t.events).includes("ready"));

    const second = t.model.live;
    expect(first.texts).toEqual([]);
    expect(first.audio).toEqual([]);
    expect(second.texts).toEqual(["Are you there?"]);
    // Audio from the moment of the move is dropped, not replayed.
    expect(second.audio).toEqual([]);
  });

  it("ends the conversation when the connection closes without goAway", async () => {
    const { tools, notes } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.live.deliver(resumption("h-1"));
    t.live.deliver(callTool("c1", "tino__save_info", { content: "note" }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.live.drop("Internal error");

    expect(t.model.lives).toHaveLength(1);
    expect(t.ends).toEqual(["Internal error"]);
    expect(t.events).toContainEqual({ type: "status", state: "closed", detail: "Internal error" });
    await t.live.until(() => resolved(t.events).length === 1);
    expect(resolved(t.events)[0]).toMatchObject({ approved: false, by: "timeout" });
    await settle();
    expect(notes).toEqual([]);
  });

  it("ends the conversation when there is no handle to resume from", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.live.deliver(resumption());
    t.live.deliver(goAway());
    await settle();
    expect(t.model.lives).toHaveLength(1);
    t.live.drop("Aborted");
    expect(t.model.lives).toHaveLength(1);
    expect(t.ends).toEqual(["Aborted"]);
  });

  it("stays on the old connection when the new one fails to open, and tries again when that one ends", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    const first = t.live;
    t.model.failNext = true;
    first.deliver(resumption("h-1"));
    first.deliver(goAway());
    await first.until(() => statuses(t.events).includes("ready"));
    expect(t.model.lives).toHaveLength(1);
    expect(t.logs).toContain("could not resume the Live session: The model is unavailable.");
    t.session.text("Still there?");
    expect(first.texts).toEqual(["Still there?"]);

    first.drop();
    await first.until(() => t.model.lives.length === 2);
    expect(t.model.live.handle).toBe("h-1");
    expect(t.ends).toEqual([]);
  });

  it("ends the conversation when it cannot resume after the connection ended", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.live.deliver(resumption("h-1"));
    t.live.deliver(callTool("c1", "tino__search", { query: "x" }));
    t.live.deliver(goAway());
    t.model.failNext = true;
    t.live.drop();
    await t.live.until(() => t.ends.length === 1);
    expect(t.ends[0]).toBe("Could not resume the session: The model is unavailable.");
    expect(statuses(t.events)).toEqual(["resuming", "closed"]);
  });

  it("closes the new connection when the page goes away while it opens", async () => {
    const { tools } = await toolsBehindWritegate();
    const t = await sessionWith(tools);
    t.live.deliver(resumption("h-1"));
    t.live.deliver(goAway());
    t.session.close();
    await t.live.until(() => t.model.lives.length === 2);
    await settle();
    expect(t.model.live.closed).toBe(true);
    expect(t.ends).toEqual([]);
  });
});
