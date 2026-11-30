import type { Confirmation, ServerEvent } from "./protocol.js";
import { type AskedWrite, classifyReply, namedCard, parseAskedWrite } from "./confirm.js";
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
//
// The Live API ends a connection after a while and says so first (goAway).
// The conversation then moves to a new connection that resumes the session
// from its last handle; the writes waiting stay where they are.

/** The part of a Live connection this needs. */
export interface LiveLike {
  sendAudio(pcm16: Buffer): void;
  endAudio(): void;
  sendText(text: string): void;
  sendToolResponse(responses: { id: string; name: string; response: Record<string, unknown> }[]): void;
  close(): void;
}

/** What a Live connection calls back with. */
export interface LiveHandlers {
  onMessage: (message: LiveMessage) => void;
  onClose: (reason: string) => void;
}

/** Opens a Live connection: a new session, or with a handle, the session it
 *  resumes. */
export type ConnectLive = (handlers: LiveHandlers, handle?: string) => Promise<LiveLike>;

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
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
}

export interface SessionOptions {
  connect: ConnectLive;
  tools: ToolHost;
  /** A JSON event for the page. */
  send: (event: ServerEvent) => void;
  /** 24 kHz PCM16 for the page to play. */
  play: (pcm16: Buffer) => void;
  /** Take a spoken yes or no as the answer. Default: true. */
  voiceConfirm?: boolean;
  /** Per tool, over `voiceConfirm`: { "vault_replace_raw": false }. A full
   *  name ("tino__vault_replace_raw") wins over a bare one. */
  voiceConfirmTools?: Record<string, boolean>;
  /** Longer tool results are cut, to keep the model's context small. */
  maxResultChars?: number;
  /** The model's side ended the conversation, and it could not be resumed. */
  onEnd?: (reason: string) => void;
  log?: (message: string) => void;
}

interface Call {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** The model got its function response. */
  answered: boolean;
  cancelled: boolean;
  /** Made on a connection that was replaced before it was answered: its
   *  response goes to the model as a message instead. */
  orphaned: boolean;
  ask?: Ask;
}

interface Pending {
  ask: Ask;
  confirmation: Confirmation;
  /** When it was asked, in this session's clock of utterances. */
  askedAt: number;
  /** The model was told that a spoken answer does not count for it. */
  toldButtons: boolean;
}

/** What waits to be sent while the connection is being replaced. */
type Outgoing = { text: string } | { call: Call; response: Record<string, unknown> };

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner,
  );

/** "1", "1 and 2", "1, 2 and 3". */
const numbers = (list: number[]): string =>
  list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

export const NOTICE = "[app]";

export class VoiceSession {
  private readonly connect: ConnectLive;
  private readonly tools: ToolHost;
  private readonly send: (event: ServerEvent) => void;
  private readonly play: (pcm16: Buffer) => void;
  private readonly voiceConfirm: boolean;
  private readonly voiceConfirmTools: Record<string, boolean>;
  private readonly maxResultChars: number;
  private readonly onEnd: (reason: string) => void;
  private readonly log: (message: string) => void;
  private readonly calls = new Map<string, Call>();
  private readonly pending = new Map<string, Pending>();
  private readonly unsubscribe: (() => void)[] = [];
  private readonly known: Set<string>;

  /** The connection in use. Messages from any other are ignored. */
  private live: LiveLike | undefined;
  /** Connections the model's side has closed. */
  private readonly gone = new WeakSet<LiveLike>();
  /** The last handle the session can be resumed from. */
  private handle: string | undefined;
  /** The last update said the session can be resumed now, and nothing has
   *  started since. */
  private resumable = false;
  /** The model said this connection ends soon. */
  private leaving = false;
  /** A new connection is opening. */
  private resuming = false;
  private outbox: Outgoing[] = [];

  /** A clock that ticks at every event that orders speech and questions. */
  private tick = 0;
  private utterance = { text: "", startedAt: 0, open: false };
  private reply = "";
  private closed = false;

  constructor(options: SessionOptions) {
    this.connect = options.connect;
    this.tools = options.tools;
    this.send = options.send;
    this.play = options.play;
    this.voiceConfirm = options.voiceConfirm ?? true;
    this.voiceConfirmTools = options.voiceConfirmTools ?? {};
    this.maxResultChars = options.maxResultChars ?? 12_000;
    this.onEnd = options.onEnd ?? (() => {});
    this.log = options.log ?? (() => {});
    this.known = new Set(this.tools.tools.map((tool) => tool.name));
    this.unsubscribe.push(
      this.tools.onAsk((ask) => this.asked(ask)),
      this.tools.onAnswered((ask, approved, by) => this.answered(ask, approved, by)),
    );
  }

  /** Opens the Live session. Throws when the model cannot be reached. */
  async start(): Promise<void> {
    const live = await this.open();
    if (this.closed) live.close();
    else this.live = live;
  }

  // ── From the page ─────────────────────────────────────────────────────────

  audio(pcm16: Buffer): void {
    if (!this.closed && !this.resuming) this.live?.sendAudio(pcm16);
  }

  audioEnd(): void {
    if (!this.closed && !this.resuming) this.live?.endAudio();
  }

  /** Typed instead of spoken. A typed yes does not approve: the buttons do. */
  text(text: string): void {
    if (this.closed || !text.trim()) return;
    this.send({ type: "transcript", who: "user", text, final: true });
    this.say(text);
  }

  answer(id: string, approve: boolean): void {
    this.pending.get(id)?.ask.answer(approve, "click");
  }

  // ── From the model ────────────────────────────────────────────────────────

  /** A message from the connection in use. */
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
      // The last handle is from before these calls.
      this.resumable = false;
      for (const call of message.toolCall.functionCalls) void this.run(call);
    }
    for (const id of message.toolCallCancellation?.ids ?? []) this.cancel(id);

    const update = message.sessionResumptionUpdate;
    if (update) {
      this.resumable = update.resumable === true && Boolean(update.newHandle);
      if (this.resumable) this.handle = update.newHandle;
      if (this.leaving && this.canMove()) void this.resume();
    }
    if (message.goAway) {
      this.leaving = true;
      this.log(`the model ends this connection in ${message.goAway.timeLeft ?? "a moment"}`);
      if (this.canMove()) void this.resume();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const { ask } of this.pending.values()) ask.answer(false, "timeout");
    for (const stop of this.unsubscribe) stop();
    this.live?.close();
  }

  // ── The connection ────────────────────────────────────────────────────────

  private async open(handle?: string): Promise<LiveLike> {
    const opened: { live?: LiveLike; closedWith?: string } = {};
    const live = await this.connect(
      {
        onMessage: (message) => {
          if (opened.live && opened.live === this.live) this.receive(message);
        },
        onClose: (reason) => {
          opened.closedWith = reason;
          if (!opened.live) return;
          this.gone.add(opened.live);
          if (opened.live === this.live) this.liveClosed(reason);
        },
      },
      handle,
    );
    opened.live = live;
    if (opened.closedWith !== undefined) {
      this.gone.add(live);
      throw new Error(opened.closedWith || "The model closed the connection.");
    }
    return live;
  }

  /** Whether moving now loses nothing: the last update said so, and no call
   *  is still waiting for its response. */
  private canMove(): boolean {
    return this.resumable && ![...this.calls.values()].some((call) => !call.answered && !call.cancelled);
  }

  private liveClosed(reason: string): void {
    if (this.closed || this.resuming) return;
    // Ended before a good moment to move: resume from the last handle there is.
    if (this.leaving && this.handle) void this.resume();
    else this.end(reason);
  }

  /** Opens a connection that resumes the session, and moves the conversation
   *  to it. Nothing is sent while it opens: audio is dropped, the rest waits. */
  private async resume(): Promise<void> {
    const handle = this.handle;
    if (this.resuming || this.closed || !handle) return;
    this.resuming = true;
    this.send({ type: "status", state: "resuming" });
    const old = this.live;
    let next: LiveLike;
    try {
      next = await this.open(handle);
    } catch (error) {
      this.resuming = false;
      const why = error instanceof Error ? error.message : String(error);
      this.log(`could not resume the Live session: ${why}`);
      if (this.closed) return;
      if (!old || this.gone.has(old)) {
        this.end(`Could not resume the session: ${why}`);
        return;
      }
      // The old connection still works: the conversation stays there for now.
      this.flush(old);
      this.send({ type: "status", state: "ready" });
      return;
    }
    if (this.closed) {
      next.close();
      return;
    }
    this.resuming = false;
    this.leaving = false;
    this.resumable = false;
    this.live = next;
    // Calls the old connection still waited on are answered as messages: the
    // new one may not know their ids.
    for (const call of this.calls.values()) if (!call.answered) call.orphaned = true;
    for (const item of this.outbox) if ("call" in item) item.call.orphaned = true;
    old?.close();
    this.flush(next);
    this.send({ type: "status", state: "ready" });
    this.log("resumed the Live session on a new connection");
  }

  private end(reason: string): void {
    if (this.closed) return;
    this.log(`the model ended the conversation: ${reason}`);
    this.send({ type: "status", state: "closed", detail: reason });
    this.close();
    this.onEnd(reason);
  }

  /** Text for the model: typed by the person, or a notice from the app. */
  private say(text: string): void {
    if (this.resuming || !this.live) this.outbox.push({ text });
    else this.live.sendText(text);
  }

  private flush(live: LiveLike): void {
    for (const item of this.outbox.splice(0)) {
      if ("text" in item) live.sendText(item.text);
      else this.deliver(live, item.call, item.response);
    }
  }

  private deliver(live: LiveLike | undefined, call: Call, response: Record<string, unknown>): void {
    if (call.orphaned) {
      live?.sendText(
        `${NOTICE} ${call.name}, called before the connection was renewed, responded: ${JSON.stringify(response)}`,
      );
    } else {
      live?.sendToolResponse([{ id: call.id, name: call.name, response }]);
    }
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

  /**
   * A yes or no counts for a write asked before the utterance began. With one
   * waiting, a plain yes answers it; with several, the reply must name one by
   * its number ("the first one, yes"). A write whose tool takes the buttons
   * is not answered by voice.
   */
  private confirmByVoice(text: string, startedAt: number): void {
    if (!text) return;
    const reply = classifyReply(text);
    if (!reply) return;
    const waiting = [...this.pending.values()]
      .filter((entry) => entry.askedAt < startedAt)
      .sort((a, b) => a.confirmation.number - b.confirmation.number);
    if (waiting.length === 0) return;
    const list = numbers(waiting.map((entry) => entry.confirmation.number));

    const named = namedCard(text);
    let target: Pending | undefined;
    if (named === undefined) {
      if (waiting.length > 1) {
        this.say(
          `${NOTICE} Actions ${list} are waiting. A spoken answer counts only when it names one by its number, ` +
            `such as "the first one, yes"; the buttons on screen answer any of them.`,
        );
        return;
      }
      target = waiting[0];
    } else if (named === "last") {
      target = waiting.at(-1);
    } else if (named !== "several") {
      target = waiting.find((entry) => entry.confirmation.number === named);
    }
    if (!target) {
      this.say(
        `${NOTICE} That answer did not name one of the actions waiting (${list}). ` +
          "Ask the user to name one by its number, or to use the buttons on screen.",
      );
      return;
    }

    if (!target.confirmation.voice) {
      if (!target.toldButtons) {
        target.toldButtons = true;
        this.say(
          `${NOTICE} Action ${target.confirmation.number}, ${target.confirmation.tool}, takes the buttons on screen: ` +
            "a spoken answer does not count for it.",
        );
      }
      return;
    }
    target.ask.answer(reply === "yes", "voice");
  }

  // ── Tools ─────────────────────────────────────────────────────────────────

  private async run(functionCall: { id?: string; name?: string; args?: Record<string, unknown> }) {
    const name = functionCall.name ?? "";
    const id = functionCall.id ?? `${name}-${++this.tick}`;
    const args = functionCall.args ?? {};
    const call: Call = { id, name, args, answered: false, cancelled: false, orphaned: false };
    this.calls.set(id, call);
    this.send({ type: "tool", callId: id, name, args, state: "running" });

    if (!this.known.has(name)) {
      this.respond(call, { error: `There is no tool named ${name}.` });
      this.send({ type: "tool", callId: id, name, args, state: "error", detail: "unknown tool" });
      this.calls.delete(id);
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
      this.say(`${NOTICE} The action ${name} that the user answered ${what}`);
    }
    this.calls.delete(id);
  }

  private respond(call: Call, response: Record<string, unknown>): void {
    call.answered = true;
    if (this.resuming) this.outbox.push({ call, response });
    else this.deliver(this.live, call, response);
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
      number: this.freeNumber(),
      summary: asked.retry ? `Retry: ${asked.summary}` : asked.summary,
      tool: call?.name ?? asked.summary,
      args: Object.keys(asked.args).length ? asked.args : (call?.args ?? {}),
      digest: asked.digest,
      // A question that cannot be tied to a tool takes the buttons.
      voice: call ? this.voiceFor(call.name) : false,
    };
    this.pending.set(ask.id, { ask, confirmation, askedAt: ++this.tick, toldButtons: false });
    this.send({ type: "confirm", confirmation });

    if (call) {
      call.ask = ask;
      this.send({ type: "tool", callId: call.id, name: call.name, args: call.args, state: "waiting" });
      if (!call.answered && !call.cancelled) {
        const how = confirmation.voice
          ? "ask whether to go ahead. The app takes their answer; do not call the tool again."
          : "ask them to answer with the buttons on screen: a spoken answer does not count for this one. " +
            "Do not call the tool again.";
        const others =
          this.pending.size > 1
            ? ` It is number ${confirmation.number} on screen; with several waiting, the user names it by its number.`
            : "";
        this.respond(call, {
          status: "waiting_for_confirmation",
          summary: confirmation.summary,
          card: confirmation.number,
          message: `Nothing has run yet. In one short sentence, tell the user what will be done and ${how}${others}`,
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

  /** Whether a spoken answer counts for this tool's writes. */
  private voiceFor(name: string): boolean {
    const bare = name.includes("__") ? name.slice(name.indexOf("__") + 2) : name;
    return this.voiceConfirmTools[name] ?? this.voiceConfirmTools[bare] ?? this.voiceConfirm;
  }

  /** The lowest number no waiting card has. */
  private freeNumber(): number {
    const taken = new Set([...this.pending.values()].map((entry) => entry.confirmation.number));
    let number = 1;
    while (taken.has(number)) number += 1;
    return number;
  }

  private answered(ask: Ask, approved: boolean, by: "voice" | "click" | "timeout"): void {
    if (!this.pending.delete(ask.id)) return;
    this.send({ type: "confirmed", id: ask.id, approved, by });
  }
}
