import { describe, expect, it } from "vitest";
import { classifyReply, parseAskedWrite } from "../src/confirm.js";
import { toGeminiParameters } from "../src/schema.js";

describe("classifyReply", () => {
  it.each([
    ["Sí", "yes"],
    ["sí, dale", "yes"],
    ["Dale.", "yes"],
    ["Confirmo", "yes"],
    ["guardalo", "yes"],
    ["ok", "yes"],
    ["de una", "yes"],
    ["Yes, go ahead", "yes"],
    ["No", "no"],
    ["no, mejor no", "no"],
    ["Cancelá", "no"],
    ["sí, no, esperá", "no"],
    ["Stop", "no"],
    ["no sé", undefined],
    ["capaz", undefined],
    ["¿qué decía?", undefined],
    ["", undefined],
    ["sí pero antes contame qué notas tenés sobre transformers y atención", undefined],
  ])("%j is %s", (text, expected) => {
    expect(classifyReply(text)).toBe(expected);
  });
});

describe("parseAskedWrite", () => {
  const message = [
    "tino__save_info",
    "",
    `Arguments: ${JSON.stringify({ content: "RAG", title: "Notas" }, null, 2)}`,
    "Digest: 0123456789ab",
  ].join("\n");

  it("reads writegate's request", () => {
    expect(parseAskedWrite(message)).toEqual({
      summary: "tino__save_info",
      args: { content: "RAG", title: "Notas" },
      digest: "0123456789ab",
      retry: false,
    });
  });

  it("reads a retry", () => {
    const retry = `The last attempt failed: timeout\nRetry it?\n\n${message}`;
    expect(parseAskedWrite(retry)).toMatchObject({ summary: "tino__save_info", retry: true, digest: "0123456789ab" });
  });

  it("keeps the first line of another server's request", () => {
    expect(parseAskedWrite("Delete 3 files?\nThey go to the trash.")).toEqual({
      summary: "Delete 3 files?",
      args: {},
      digest: "",
      retry: false,
    });
  });
});

describe("toGeminiParameters", () => {
  it("keeps what Gemini reads of a FastMCP schema, and drops the rest", () => {
    // What TINO's save_info declares, as FastMCP writes it.
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      title: "save_infoArguments",
      type: "object",
      additionalProperties: false,
      properties: {
        content: { title: "Content", type: "string", description: "Contenido completo" },
        title: {
          anyOf: [{ type: "string" }, { type: "null" }],
          default: null,
          title: "Title",
          description: "Título humano",
        },
        defer_groom: { type: "boolean", default: false, title: "Defer Groom" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
        tags: { type: ["array", "null"], items: { type: "string" } },
      },
      required: ["content"],
    };
    expect(toGeminiParameters(schema)).toEqual({
      type: "object",
      properties: {
        content: { type: "string", description: "Contenido completo" },
        title: { type: "string", description: "Título humano" },
        defer_groom: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["content"],
    });
  });

  it("inlines references and keeps real unions", () => {
    const schema = {
      type: "object",
      $defs: { Kind: { type: "string", enum: ["a", "b"] } },
      properties: {
        kind: { $ref: "#/$defs/Kind", description: "Which one" },
        value: { anyOf: [{ type: "string" }, { type: "number" }] },
      },
    };
    expect(toGeminiParameters(schema)).toEqual({
      type: "object",
      properties: {
        kind: { type: "string", enum: ["a", "b"], description: "Which one" },
        value: { anyOf: [{ type: "string" }, { type: "number" }] },
      },
    });
  });

  it("gives a tool without input an empty object", () => {
    expect(toGeminiParameters(undefined)).toEqual({ type: "object", properties: {} });
    expect(toGeminiParameters({ type: "object" })).toEqual({ type: "object", properties: {} });
  });
});

describe("configuration", async () => {
  const { existsSync } = await import("node:fs");
  const { parseConfig } = await import("../src/config.js");
  const { resolveCommand } = await import("../src/tools.js");

  it("fills in defaults and the environment", () => {
    const config = parseConfig(
      { mcp: { command: "uv", args: ["run", "--directory", "${BRAIN}", "tino"], env: { KEY: "${KEY}" } } },
      { BRAIN: "C:/brain", KEY: "k" },
    );
    expect(config).toMatchObject({ model: "gemini-3.8-live", port: 4320, voiceConfirm: true, answerTimeoutSeconds: 55 });
    expect(config.mcp.args).toEqual(["run", "--directory", "C:/brain", "tino"]);
    expect(config.mcp.env).toEqual({ KEY: "k" });
    expect(() => parseConfig({ mcp: { command: "x", args: ["${MISSING}"] } }, {})).toThrow(/MISSING is not set/);
    expect(() => parseConfig({}, {})).toThrow(/mcp/);
  });

  it("runs the bundled writegate for writegate-mcp", () => {
    const { command, args } = resolveCommand({ command: "writegate-mcp", args: ["--config", "w.json"], env: {} });
    expect(command).toBe(process.execPath);
    expect(existsSync(args[0] ?? "")).toBe(true);
    expect(args.slice(1)).toEqual(["--config", "w.json"]);
  });
});
