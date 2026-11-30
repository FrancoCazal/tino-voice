// Small parsers for confirmations: what the person said, which card they
// named, and what writegate asked.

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

/** Words that name a card by its place. */
const ORDINALS: Record<string, number | "last"> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: "last",
  primero: 1, primera: 1, primer: 1, segundo: 2, segunda: 2, tercero: 3, tercera: 3, tercer: 3,
  cuarto: 4, cuarta: 4, quinto: 5, quinta: 5, ultimo: "last", ultima: "last",
};

/** Number words, which name a card only after a word in `MARKERS`. */
const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
};

/** "number two", "card two", and in Spanish "la dos", "el dos", "número dos",
 *  "ficha dos". Without one, "one" is too common a word: "that one". */
const MARKERS = new Set(["number", "card", "la", "el", "numero", "ficha", "tarjeta"]);

/** "a second", "one second", "un segundo": a moment, not the second card. */
const MOMENT = new Set(["a", "one", "un"]);

/**
 * Which card a spoken reply names: "the first one, yes" is 1, "la segunda, no"
 * is 2, "number 3" is 3, "the last one" is the last. A reply that names none
 * is `undefined`, and one that names more than one is `"several"`.
 */
export function namedCard(text: string): number | "last" | "several" | undefined {
  const words = fold(text).split(/\s+/).filter(Boolean);
  const named = new Set<number | "last">();
  words.forEach((word, index) => {
    const before = words[index - 1] ?? "";
    const ordinal = ORDINALS[word];
    if (ordinal !== undefined) {
      if (!(ordinal === 2 && MOMENT.has(before))) named.add(ordinal);
      return;
    }
    const digit = /^([1-9])(st|nd|rd|th)?$/.exec(word)?.[1];
    const number = NUMBERS[word];
    if (digit) named.add(Number(digit));
    else if (number !== undefined && MARKERS.has(before)) named.add(number);
  });
  if (named.size === 0) return undefined;
  if (named.size > 1) return "several";
  return [...named][0];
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
  const summary = (body.split("\n")[0] ?? "").trim() || "An action";
  return { summary, args, digest, retry };
}
