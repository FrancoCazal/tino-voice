import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import type { ServerEvent } from "../src/protocol.js";
import { yesNoField } from "../src/tools.js";
import { callTool, say, selfConfirmingServer, sessionWith } from "./helpers.js";

const confirmations = (events: ServerEvent[]) =>
  events.flatMap((event) => (event.type === "confirm" ? [event.confirmation] : []));

describe("a server that asks its own questions", () => {
  it("gets a spoken yes in its own field", async () => {
    const { tools, documents } = await selfConfirmingServer();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "delete_document", { document_id: 3 }));
    await t.live.until(() => confirmations(t.events).length === 1);
    expect(confirmations(t.events)[0]).toMatchObject({
      summary: 'Delete "Manual" (document 3) from the collection "Support"? It cannot be undone.',
      args: { document_id: 3 },
      digest: "",
    });
    t.session.receive(say("Sí"));
    await t.live.until(() => t.live.texts.length === 1);
    expect(documents.has(3)).toBe(false);
    expect(t.live.texts[0]).toMatch(/finished\. Result:\ndeleted/);
  });

  it("gets a spoken no as a no", async () => {
    const { tools, documents } = await selfConfirmingServer();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "delete_document", { document_id: 3 }));
    await t.live.until(() => confirmations(t.events).length === 1);
    t.session.receive(say("No"));
    await t.live.until(() => t.live.texts.length === 1);
    expect(documents.has(3)).toBe(true);
    expect(t.live.texts[0]).toMatch(/Nothing was deleted: accept/);
  });

  it("declines a form that asks for more than yes or no, without showing it", async () => {
    const { tools } = await selfConfirmingServer();
    const t = await sessionWith(tools);
    t.session.receive(callTool("c1", "survey", {}));
    await t.live.until(() => t.live.responses.length === 1);
    expect(confirmations(t.events)).toEqual([]);
    expect(t.live.responses[0]?.response).toEqual({ output: "decline" });
  });
});

describe("yesNoField", () => {
  it.each([
    [{ type: "object", properties: { approve: { type: "boolean" } } }, "approve"],
    [{ type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] }, "confirm"],
    [{ type: "object", properties: {} }, null],
    [undefined, null],
    [{ type: "object", properties: { name: { type: "string" } } }, undefined],
    [{ type: "object", properties: { a: { type: "boolean" }, b: { type: "boolean" } } }, undefined],
  ])("%j → %j", (schema, expected) => {
    expect(yesNoField(schema)).toBe(expected);
  });
});

describe("the examples", () => {
  it.each(["tino", "whisperdocs"])("%s parses, and names only read, write or hide", (name) => {
    const own = JSON.parse(readFileSync(`examples/${name}/tino-voice.config.json`, "utf8")) as unknown;
    const config = parseConfig(own, {});
    expect(config.mcp.command).toBe("writegate-mcp");
    const gate = JSON.parse(readFileSync(`examples/${name}/writegate.config.json`, "utf8")) as {
      upstreams: Record<string, { tools?: Record<string, string> }>;
    };
    for (const upstream of Object.values(gate.upstreams)) {
      for (const policy of Object.values(upstream.tools ?? {})) expect(["read", "write", "hide"]).toContain(policy);
    }
  });
});
