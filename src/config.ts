import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const server = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  /** Values may name variables of this process's environment: "${VAULT_PATH}". */
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().optional(),
});

export const configSchema = z.object({
  /** What the assistant is called, on the page and to the model. */
  name: z.string().min(1).default("Tino"),
  /** What the page calls each tool: { "search_documents": "Search the documents" }.
   *  A tool not listed keeps a built-in label, or its name. */
  labels: z.record(z.string(), z.string()).default({}),
  /** A Gemini model that speaks the Live API. */
  model: z.string().default("gemini-3.8-live"),
  voice: z.string().optional(),
  /** Added to the built-in instructions: who the user is, how to speak. */
  instructions: z.string().optional(),
  nonBlockingTools: z.boolean().default(true),
  host: z.string().default("127.0.0.1"),
  port: z.number().int().min(0).max(65535).default(4320),
  /** Take a spoken yes or no as the answer to a write. Off: buttons only. */
  voiceConfirm: z.boolean().default(true),
  /** Per tool, over `voiceConfirm`: { "vault_replace_raw": false }. A tool is
   *  named as the model sees it ("tino__vault_replace_raw") or bare. */
  voiceConfirmTools: z.record(z.string(), z.boolean()).default({}),
  /** Seconds a write waits for an answer. MCP requests time out at 60. */
  answerTimeoutSeconds: z.number().positive().max(58).default(55),
  maxResultChars: z.number().int().positive().default(12_000),
  /** The MCP server to talk to: writegate-mcp in front of your tools. */
  mcp: server,
});

export type Config = z.output<typeof configSchema>;

/** Replaces "${NAME}" with the variable's value; a missing variable is an error. */
export function interpolate(value: string, env: NodeJS.ProcessEnv): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const found = env[name];
    if (found === undefined) throw new Error(`The environment variable ${name} is not set.`);
    return found;
  });
}

export function parseConfig(raw: unknown, env: NodeJS.ProcessEnv = process.env): Config {
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n${issues.join("\n")}`);
  }
  const config = result.data;
  config.mcp.args = config.mcp.args.map((arg) => interpolate(arg, env));
  config.mcp.env = Object.fromEntries(
    Object.entries(config.mcp.env).map(([key, value]) => [key, interpolate(value, env)]),
  );
  return config;
}

/** Reads the configuration file. A relative `mcp.cwd` is resolved against the
 *  file's folder, and so is the server's working directory when none is set. */
export function loadConfig(path: string, env: NodeJS.ProcessEnv = process.env): Config {
  const config = parseConfig(JSON.parse(readFileSync(path, "utf8")), env);
  const base = dirname(resolve(path));
  config.mcp.cwd = config.mcp.cwd ? resolve(base, config.mcp.cwd) : base;
  return config;
}
