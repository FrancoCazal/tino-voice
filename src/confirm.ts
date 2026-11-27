// Two small parsers for confirmations: what the person said, and what
// writegate asked.

const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ' ]+/g, " ")
    .trim();

const YES = new Set([
  "si", "dale", "confirmo", "confirmado", "confirma", "confirmalo", "guardalo", "guarda",
  "hacelo", "adelante", "ok", "okay", "okey", "listo", "claro", "obvio", "perfecto",
  "correcto", "exacto", "afirmativo", "yes", "yeah", "yep", "sure", "approve", "approved",
]);

const NO = new Set([
  "no", "nop", "nah", "cancela", "cancelalo", "cancelar", "cancelado", "espera", "negativo",
  "nunca", "tampoco", "stop", "wait", "cancel", "dont", "don't", "rechazo", "rechazalo",
]);

/** Phrases that sound like an answer and are not one. */
const UNSURE = ["no se", "nose", "capaz", "quizas", "tal vez", "maybe", "not sure", "a ver"];

/** The longest reply taken as an answer. Longer speech is conversation. */
const MAX_WORDS = 8;

/**
 * Whether a spoken reply approves or declines. Deliberately strict: a reply
 * with any word of refusal or doubt is not a yes, and anything unclear is
 * `undefined`, which leaves the write waiting.
 */
export function classifyReply(text: string): "yes" | "no" | undefined {
  const folded = fold(text);
  if (!folded) return undefined;
  const words = folded.split(/\s+/);
  if (words.length > MAX_WORDS) return undefined;
  const padded = ` ${folded} `;
  if (UNSURE.some((phrase) => padded.includes(` ${phrase} `))) return undefined;
  if (words.some((word) => NO.has(word))) return "no";
  if (words.some((word) => YES.has(word)) || folded === "de una") return "yes";
  return undefined;
}

export interface AskedWrite {
  summary: string;
  args: Record<string, unknown>;
  digest: string;
  /** writegate asks again, after a failed attempt. */
  retry: boolean;
}

/**
 * Reads the message of writegate's approval request:
 *
 *     <summary>
 *
 *     Arguments: { ...json }
 *     Digest: 0123456789ab
 *
 * Another server's request comes back with its first line as the summary.
 */
export function parseAskedWrite(message: string): AskedWrite {
  const retry = message.startsWith("The last attempt failed:");
  const body = retry ? message.slice(message.indexOf("\n\n") + 2) : message;
  const digest = /^Digest: ([0-9a-f]+)\s*$/m.exec(body)?.[1] ?? "";
  const argsStart = body.indexOf("Arguments: ");
  const argsEnd = body.lastIndexOf("\nDigest: ");
  let args: Record<string, unknown> = {};
  if (argsStart !== -1 && argsEnd > argsStart) {
    try {
      const parsed: unknown = JSON.parse(body.slice(argsStart + "Arguments: ".length, argsEnd));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      // Not writegate's format: keep the summary only.
    }
  }
  const summary = (body.split("\n")[0] ?? "").trim() || "Una acción";
  return { summary, args, digest, retry };
}
