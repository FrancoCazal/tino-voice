// What the server and the page say to each other over the WebSocket.
//
// Binary frames carry audio: 16 kHz PCM16 from the page, 24 kHz PCM16 to it.
// Text frames carry these JSON messages.

/** A write waiting for the person's yes or no. */
export interface Confirmation {
  id: string;
  /** Its number on screen, the lowest one no other waiting card has. A spoken
   *  answer names it when several wait: "the first one, yes". */
  number: number;
  /** What the write does, in one line. */
  summary: string;
  tool: string;
  args: Record<string, unknown>;
  /** The first characters of writegate's digest of tool, arguments and user. */
  digest: string;
  /** A spoken answer counts for it. Otherwise only the buttons do. */
  voice: boolean;
}

export type ServerEvent =
  /** `resuming`: the conversation moves to a new Live connection. */
  | { type: "status"; state: "connecting" | "ready" | "resuming" | "closed"; detail?: string }
  | { type: "transcript"; who: "user" | "assistant"; text: string; final: boolean }
  | {
      type: "tool";
      callId: string;
      name: string;
      args: Record<string, unknown>;
      state: "running" | "waiting" | "done" | "refused" | "error" | "cancelled";
      detail?: string;
    }
  | { type: "confirm"; confirmation: Confirmation }
  | { type: "confirmed"; id: string; approved: boolean; by: "voice" | "click" | "timeout" }
  | { type: "interrupted" }
  | { type: "error"; message: string };

export type ClientEvent =
  | { type: "answer"; id: string; approve: boolean }
  | { type: "text"; text: string }
  | { type: "audio-end" };

/** GET /config.json: what the page needs to know before it connects. */
export interface PageConfig {
  name: string;
  labels: Record<string, string>;
  voiceConfirm: boolean;
}

export const INPUT_SAMPLE_RATE = 16_000;
export const OUTPUT_SAMPLE_RATE = 24_000;
