import type { Confirmation, ServerEvent } from "./protocol.js";
import { type AskedWrite, classifyReply, parseAskedWrite } from "./confirm.js";
import type { Ask, ToolHost } from "./tools.js";

// One conversation: the page, the Live model and the MCP tools.
//
// A tool call from the model goes to the MCP server. A read answers the model
// with its result. A write, behind writegate, makes the server ask for
// approval: the model is answered at once that the write is waiting, the page
// shows what it is, and the person answers by voice or with a button. The
// write's result reaches the model later, as a message from the app.
//
// The model cannot approve anything: it has no function for that, and a yes
// counts only when it is in the transcript of the person's own microphone,
// said after the question.

/** The part of the Live session this needs. */
export interface LiveLike {
  sendAudio(pcm16: Buffer): void;
  endAudio(): void;
  sendText(text: string): void;
  sendToolResponse(responses: { id: string; name: string; response: Record<string, unknown> }[]): void;
  close(): void;
}

interface Transcription {
  text?: string;
  finished?: boolean;
}

/** The parts of a Live server message this reads. */
export interface LiveMessage {
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string }; text?: string }[] };
    turnComplete?: boolean;
    interrupted?: boolean;
    inputTranscription?: Transcription;
    outputTranscription?: Transcription;
  };
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[] };
  toolCallCancellation?: { ids?: string[] };
  goAway?: { timeLeft?: string };
}

export interface SessionOptions {
  live: LiveLike;
  tools: ToolHost;
  /** A JSON event for the page. */
  send: (event: ServerEvent) => void;
  /** 24 kHz PCM16 for the page to play. */
  play: (pcm16: Buffer) => void;
  /** Take a spoken yes or no as the answer. Default: true. */
  voiceConfirm?: boolean;
  /** Longer tool results are cut, to keep the model's context small. */
  maxResultChars?: number;
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** The model got its function response. */
  answered: boolean;
  cancelled: boolean;
  ask?: Ask;
}

interface Pending {
  ask: Ask;
  confirmation: Confirmation;
  /** When it was asked, in this session's clock of utterances. */
  askedAt: number;
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );

export const NOTICE = "[app]";

export class VoiceSession {
  private readonly live: LiveLike;
  private readonly tools: ToolHost;
  private readonly send: (event: ServerEvent) => void;
  private readonly play: (pcm16: Buffer) => void;
  private readonly voiceConfirm: boolean;
  private readonly maxResultChars: number;
  private readonly calls = new Map<string, Call>();
  private readonly pending = new Map<string, Pending>();
  private readonly unsubscribe: (() => void)[] = [];
  private readonly known: Set<string>;

  /** A clock that ticks at every event that orders speech and questions. */
  private tick = 0;
  private utterance = { text: "", startedAt: 0, open: false };
  private reply = "";
  private closed = false;

  constructor(options: SessionOptions) {
    this.live = options.live;
    this.tools = options.tools;
    this.send = options.send;
    this.play = options.play;
    this.voiceConfirm = options.voiceConfirm ?? true;
    this.maxResultChars = options.maxResultChars ?? 12_000;
    this.known = new Set(this.tools.tools.map((tool) => tool.name));
    this.unsubscribe.push(
      this.tools.onAsk((ask) => this.asked(ask)),
      this.tools.onAnswered((ask, approved, by) => this.answered(ask, approved, by)),
    );
  }

  // ── From the page ─────────────────────────────────────────────────────────

  audio(pcm16: Buffer): void {
    if (!this.closed) this.live.sendAudio(pcm16);
  }

  audioEnd(): void {
    if (!this.closed) this.live.endAudio();
  }

  /** Typed instead of spoken. A typed yes does not approve: the buttons do. */
  text(text: string): void {
    if (this.closed || !text.trim()) return;
    this.send({ type: "transcript", who: "user", text, final: true });
    this.live.sendText(text);
  }

  answer(id: string, approve: boolean): void {
    this.pending.get(id)?.ask.answer(approve, "click");
  }

  // ── From the model ────────────────────────────────────────────────────────

  receive(message: LiveMessage): void {
    if (this.closed) return;
    const content = message.serverContent;
    if (content?.inputTranscription?.text) this.heard(content.inputTranscription);
    else if (content?.inputTranscription?.finished) this.endUtterance();

    if (content?.modelTurn?.parts?.length || content?.outputTranscription?.text) this.endUtterance();
    for (const part of content?.modelTurn?.parts ?? []) {
      const data = part.inlineData;
      if (data?.data && data.mimeType?.startsWith("audio/")) this.play(Buffer.from(data.data, "base64"));
    }
    if (content?.outputTranscription?.text) {
      this.reply += content.outputTranscription.text;
      this.send({ type: "transcript", who: "assistant", text: this.reply, final: false });
    }
    if (content?.interrupted) {
      this.send({ type: "interrupted" });
      this.finishReply();
    }
    if (content?.turnComplete) {
      this.endUtterance();
      this.finishReply();
    }

    if (message.toolCall?.functionCalls?.length) {
      this.endUtterance();
      for (const call of message.toolCall.functionCalls) void this.run(call);
    }
    for (const id of message.toolCallCancellation?.ids ?? []) this.cancel(id);
    if (message.goAway) {
      this.send({ type: "status", state: "ready", detail: `The model will disconnect in ${message.goAway.timeLeft ?? "a moment"}.` });
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const { ask } of this.pending.values()) ask.answer(false, "timeout");
    for (const stop of this.unsubscribe) stop();
    this.live.close();
  }

  // ── Speech ────────────────────────────────────────────────────────────────

  private heard(transcription: Transcription): void {
    if (!this.utterance.open) {
      this.utterance = { text: "", startedAt: ++this.tick, open: true };
    }
    this.utterance.text += transcription.text ?? "";
    this.send({ type: "transcript", who: "user", text: this.utterance.text.trim(), final: false });
    if (transcription.finished) this.endUtterance();
  }

  private endUtterance(): void {
    if (!this.utterance.open) return;
    this.utterance.open = false;
    const text = this.utterance.text.trim();
    this.send({ type: "transcript", who: "user", text, final: true });
    this.confirmByVoice(text, this.utterance.startedAt);
  }

  private finishReply(): void {
    if (!this.reply) return;
    this.send({ type: "transcript", who: "assistant", text: this.reply, final: true });
    this.reply = "";
  }

  /** A yes or no counts for the one write waiting, if it was said after the
   *  question. With two writes waiting, only the buttons answer. */
  private confirmByVoice(text: string, startedAt: number): void {
    if (!this.voiceConfirm || !text) return;
    const reply = classifyReply(text);
    if (!reply) return;
    const waiting = [...this.pending.values()].filter((entry) => entry.askedAt < startedAt);
    if (waiting.length === 1 && waiting[0]) {
      waiting[0].ask.answer(reply === "yes", "voice");
    } else if (waiting.length > 1) {
      this.live.sendText(
        `${NOTICE} There are ${waiting.length} actions waiting. Ask the user to answer each one with the buttons on screen.`,
      );
    }
  }

  // ── Tools ─────────────────────────────────────────────────────────────────

  private async run(functionCall: { id?: string; name?: string; args?: Record<string, unknown> }) {
    const name = functionCall.name ?? "";
    const id = functionCall.id ?? `${name}-${++this.tick}`;
    const args = functionCall.args ?? {};
    const call: Call = { id, name, args, answered: false, cancelled: false };
    this.calls.set(id, call);
    this.send({ type: "tool", callId: id, name, args, state: "running" });

    if (!this.known.has(name)) {
      this.respond(call, { error: `There is no tool named ${name}.` });
      this.send({ type: "tool", callId: id, name, args, state: "error", detail: "unknown tool" });
      return;
    }

    const outcome = await this.tools.call(name, args);
    if (this.closed) return;
    const text = this.cut(outcome.text);
    const refused = !outcome.ok && /^(Refused|Rejected|The approval)/.test(outcome.text);
    const state = call.cancelled ? "cancelled" : outcome.ok ? "done" : refused ? "refused" : "error";
    this.send({ type: "tool", callId: id, name, args, state, detail: text.slice(0, 500) });

    if (!call.answered) {
      if (!call.cancelled) this.respond(call, outcome.ok ? { output: text } : { error: text });
    } else {
      // The model was told the write is waiting; now it gets what happened.
      const what = outcome.ok ? `finished. Result:\n${text}` : `did not run: ${text}`;
      this.live.sendText(`${NOTICE} The action ${name} that the user answered ${what}`);
    }
    this.calls.delete(id);
  }

  private respond(call: Call, response: Record<string, unknown>): void {
    call.answered = true;
    this.live.sendToolResponse([{ id: call.id, name: call.name, response }]);
  }

  private cancel(id: string): void {
    const call = this.calls.get(id);
    if (!call) return;
    call.cancelled = true;
    // A write still waiting for its answer is declined: the model moved on.
    if (call.ask && !call.ask.settled) call.ask.answer(false, "timeout");
  }

  private cut(text: string): string {
    return text.length <= this.maxResultChars
      ? text
      : `${text.slice(0, this.maxResultChars)}\n[cut: ${text.length - this.maxResultChars} more characters]`;
  }

  // ── Approvals ─────────────────────────────────────────────────────────────

  private asked(ask: Ask): void {
    if (this.closed) {
      ask.answer(false, "timeout");
      return;
    }
    const asked = parseAskedWrite(ask.message);
    const call = this.callFor(asked);
    const confirmation: Confirmation = {
      id: ask.id,
      summary: asked.retry ? `Retry: ${asked.summary}` : asked.summary,
      tool: call?.name ?? asked.summary,
      args: Object.keys(asked.args).length ? asked.args : (call?.args ?? {}),
      digest: asked.digest,
    };
    this.pending.set(ask.id, { ask, confirmation, askedAt: ++this.tick });
    this.send({ type: "confirm", confirmation });

    if (call) {
      call.ask = ask;
      this.send({ type: "tool", callId: call.id, name: call.name, args: call.args, state: "waiting" });
      if (!call.answered && !call.cancelled) {
        this.respond(call, {
          status: "waiting_for_confirmation",
          summary: confirmation.summary,
          message:
            "Nothing has run yet. In one short sentence, tell the user what will be done and ask " +
            "whether to go ahead. The app takes their answer; do not call the tool again.",
        });
      }
    }
  }

  /** The call a question is about: the one with the same arguments, or the
   *  oldest write still in flight. */
  private callFor(asked: AskedWrite): Call | undefined {
    const open = [...this.calls.values()].filter((call) => !call.ask);
    const key = canonical(asked.args);
    return open.find((call) => canonical(call.args) === key) ?? open[0];
  }

  private answered(ask: Ask, approved: boolean, by: "voice" | "click" | "timeout"): void {
    if (!this.pending.delete(ask.id)) return;
    this.send({ type: "confirmed", id: ask.id, approved, by });
  }
}
