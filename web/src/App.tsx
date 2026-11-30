import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { ClientEvent, Confirmation, PageConfig, ServerEvent } from "../../src/protocol.js";
import { Player, startMicrophone } from "./audio.js";
import { setLabels, t, toolLabel } from "./i18n.js";

/** `resuming`: the server moves the conversation to a new Live connection. */
type Phase = "idle" | "connecting" | "live" | "resuming" | "closed";

interface Line {
  id: number;
  who: "user" | "assistant";
  text: string;
  final: boolean;
}

type ToolEvent = Extract<ServerEvent, { type: "tool" }>;

interface Outcome {
  id: string;
  text: string;
  good: boolean;
}

let nextLine = 0;

/** How tall each bar of the level meter is, as a share of the voice's level. */
const BARS = [0.35, 0.6, 1, 0.5, 0.85, 0.7, 0.4, 0.65, 0.3];

/** Moves the light under the pointer: CSS variables, so React does not re-render. */
function follow(event: React.PointerEvent<HTMLDivElement>) {
  if (event.pointerType !== "mouse") return;
  const box = event.currentTarget.getBoundingClientRect();
  event.currentTarget.style.setProperty("--mx", `${Math.round(event.clientX - box.left)}px`);
  event.currentTarget.style.setProperty("--my", `${Math.round(event.clientY - box.top)}px`);
}

function unfollow(event: React.PointerEvent<HTMLDivElement>) {
  event.currentTarget.style.setProperty("--mx", "-999px");
  event.currentTarget.style.setProperty("--my", "-999px");
}

export function App() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [micOn, setMicOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [lines, setLines] = useState<Line[]>([]);
  const [activity, setActivity] = useState<ToolEvent[]>([]);
  const [asks, setAsks] = useState<Confirmation[]>([]);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [problem, setProblem] = useState<string>();
  const [config, setConfig] = useState<PageConfig>({ name: "Tino", labels: {}, voiceConfirm: true });
  const [draft, setDraft] = useState("");

  const socket = useRef<WebSocket | undefined>(undefined);
  const player = useRef(new Player());
  const stopMic = useRef<(() => void) | undefined>(undefined);
  const bottom = useRef<HTMLDivElement>(null);

  const send = (event: ClientEvent) => socket.current?.send(JSON.stringify(event));

  const handle = useCallback((event: ServerEvent) => {
    switch (event.type) {
      case "status":
        if (event.state === "ready") setPhase("live");
        if (event.state === "resuming") setPhase("resuming");
        if (event.state === "closed") {
          setPhase("closed");
          if (event.detail) setProblem(event.detail);
        }
        break;
      case "transcript":
        setLines((current) => {
          const index = current.findLastIndex((line) => line.who === event.who && !line.final);
          if (index === -1) {
            if (!event.text) return current;
            return [...current, { id: nextLine++, who: event.who, text: event.text, final: event.final }];
          }
          const next = [...current];
          next[index] = { ...(next[index] as Line), text: event.text, final: event.final };
          return event.final && !event.text ? next.filter((_, i) => i !== index) : next;
        });
        break;
      case "tool":
        setActivity((current) => {
          const others = current.filter((item) => item.callId !== event.callId);
          return [event, ...others].slice(0, 30);
        });
        break;
      case "confirm":
        setAsks((current) => [...current, event.confirmation].sort((a, b) => a.number - b.number));
        break;
      case "confirmed":
        setAsks((current) => current.filter((ask) => ask.id !== event.id));
        setOutcomes((current) => [
          {
            id: event.id,
            good: event.approved,
            text: event.approved
              ? event.by === "voice"
                ? t.approvedVoice
                : t.approvedClick
              : event.by === "timeout"
                ? t.timedOut
                : t.rejected,
          },
          ...current,
        ].slice(0, 3));
        break;
      case "interrupted":
        player.current.stop();
        break;
      case "error":
        setProblem(event.message);
        break;
    }
  }, []);

  const startMic = async () => {
    try {
      stopMic.current = await startMicrophone(
        (pcm) => {
          if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(pcm);
        },
        setLevel,
      );
      setMicOn(true);
    } catch {
      setProblem(t.micDenied);
    }
  };

  const muteMic = () => {
    stopMic.current?.();
    stopMic.current = undefined;
    setMicOn(false);
    send({ type: "audio-end" });
  };

  const start = async () => {
    setProblem(undefined);
    setPhase("connecting");
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    ws.onmessage = (message: MessageEvent<string | ArrayBuffer>) => {
      if (typeof message.data === "string") handle(JSON.parse(message.data) as ServerEvent);
      else player.current.play(message.data);
    };
    ws.onclose = () => {
      stopMic.current?.();
      stopMic.current = undefined;
      setMicOn(false);
      setAsks([]);
      setPhase((current) => (current === "idle" ? current : "closed"));
    };
    socket.current = ws;
    await startMic();
  };

  const end = () => {
    socket.current?.close();
    socket.current = undefined;
    player.current.stop();
    setPhase("idle");
  };

  const answer = (id: string, approve: boolean) => send({ type: "answer", id, approve });

  // While the server resumes, what is typed waits there for the new connection.
  const talking = phase === "live" || phase === "resuming";
  const inCall = talking || phase === "connecting";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !talking) return;
    send({ type: "text", text });
    setDraft("");
  };

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [lines, asks]);

  useEffect(() => () => socket.current?.close(), []);

  useEffect(() => {
    fetch("/config.json")
      .then((response) => (response.ok ? (response.json() as Promise<PageConfig>) : undefined))
      .then((loaded) => {
        if (!loaded) return;
        setLabels(loaded.labels);
        setConfig(loaded);
        document.title = loaded.name;
      })
      .catch(() => {});
  }, []);

  const statusText =
    phase === "connecting"
      ? t.connecting
      : phase === "resuming"
        ? t.resuming
        : phase === "live"
          ? micOn
            ? t.ready
            : t.muted
          : phase === "closed"
            ? t.closed
            : t.idle;

  return (
    <div
      className="shell"
      style={{ "--who": `${Math.max(4.5, config.name.length * 0.62).toFixed(2)}rem` } as React.CSSProperties}
      onPointerMove={follow}
      onPointerLeave={unfollow}
    >
      <header className="bar">
        <div className="brand">
          <Logo />
          <h1>{config.name}</h1>
        </div>
        <p className={`status status-${phase}`} role="status">
          <span className="dot" aria-hidden="true" />
          {statusText}
        </p>
        {inCall ? (
          <button type="button" className="quiet" onClick={end}>
            {t.end}
          </button>
        ) : null}
      </header>

      <main className="talk" aria-live="polite">
        <div className="column">
        {lines.length === 0 ? (
          <section className="empty">
            <h2>{t.emptyTitle}</h2>
            <p>{t.emptyBody(config.name)}</p>
          </section>
        ) : (
          <ol className="lines">
            {lines.map((line) => (
              <li key={line.id} className={`line line-${line.who}${line.final ? "" : " line-live"}`}>
                <span className="who">{line.who === "user" ? t.you : config.name}</span>
                <p>{line.text}</p>
              </li>
            ))}
          </ol>
        )}

        {asks.map((ask) => (
          <ConfirmCard key={ask.id} ask={ask} onAnswer={answer} several={asks.length > 1} />
        ))}
        {outcomes.length > 0 && asks.length === 0 ? (
          <p className={`outcome ${outcomes[0]?.good ? "outcome-good" : "outcome-bad"}`}>{outcomes[0]?.text}</p>
        ) : null}
        {problem ? <p className="problem" role="alert">{problem}</p> : null}
        <div ref={bottom} />
        </div>
      </main>

      <aside className={`ledger${activity.length === 0 ? " ledger-empty" : ""}`} aria-label={t.activity}>
        <h2>{t.activity}</h2>
        {activity.length === 0 ? (
          <p className="muted">{t.noActivity}</p>
        ) : (
          <ul>
            {activity.map((item) => (
              <li key={item.callId} className={`slip slip-${item.state}`}>
                <span className="slip-name">{toolLabel(item.name)}</span>
                <span className="slip-args">{argsLine(item.args)}</span>
                <span className="slip-state">{t.state[item.state]}</span>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <footer className="controls">
        <div className="dock">
          <div className={`mic-wrap${micOn ? " listening" : ""}`}>
            <button
              type="button"
              className={`mic${micOn ? " mic-on" : ""}`}
              style={{ "--level": level.toFixed(2) } as React.CSSProperties}
              onClick={inCall ? (micOn ? muteMic : startMic) : start}
              aria-pressed={micOn}
              aria-label={inCall ? (micOn ? t.mute : t.unmute) : t.start}
            >
              <MicIcon off={!micOn && inCall} />
            </button>
          </div>
          <div className="level" aria-hidden="true">
            {BARS.map((share, index) => (
              <span key={index} style={{ height: `${micOn ? Math.round(4 + level * 24 * share) : 3}px` }} />
            ))}
          </div>
          <form className="type" onSubmit={submit}>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t.typePlaceholder}
              disabled={!talking}
              aria-label={t.typePlaceholder}
            />
            <button type="submit" className="quiet" disabled={!talking || !draft.trim()}>
              {t.send}
            </button>
          </form>
        </div>
      </footer>
    </div>
  );
}

function ConfirmCard(props: { ask: Confirmation; several: boolean; onAnswer: (id: string, approve: boolean) => void }) {
  const { ask, several, onAnswer } = props;
  const entries = Object.entries(ask.args);
  // With several cards, a spoken answer names the card by its number.
  const hint = !ask.voice ? t.sayItOff : several ? t.sayNumber(ask.number) : t.sayIt;
  return (
    <section className="card" aria-label={`${t.confirmTitle} ${ask.number}`}>
      <span className="card-tab" aria-hidden="true">
        {t.cardTab} {ask.number}
      </span>
      <header className="card-head">
        <span>{t.confirmTitle}</span>
        {ask.digest ? (
          <span className="card-digest">
            {t.digest} {ask.digest}
          </span>
        ) : null}
      </header>
      <h3>{toolLabel(ask.tool)}</h3>
      {entries.length > 0 ? (
        <dl className="card-args">
          {entries.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{preview(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="card-actions">
        <button type="button" className="go" onClick={() => onAnswer(ask.id, true)}>
          {t.approve}
        </button>
        <button type="button" className="stop" onClick={() => onAnswer(ask.id, false)}>
          {t.reject}
        </button>
        <p className="muted">
          {ask.voice ? <WaveIcon /> : null}
          {hint}
        </p>
      </div>
    </section>
  );
}

function preview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 420 ? `${text.slice(0, 420)}…` : text;
}

function argsLine(args: Record<string, unknown>): string {
  const first = Object.values(args).find((value) => typeof value === "string" && value.trim());
  if (typeof first !== "string") return "";
  return first.length > 60 ? `${first.slice(0, 60)}…` : first;
}

function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="6" fill="#14171c" stroke="#2e333b" />
      <path d="M10 6v20" stroke="#89ceff" strokeWidth="2" strokeLinecap="round" />
      <path d="M14 11h10M14 16h6M14 21h8" stroke="#ededed" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function WaveIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" stroke="#89ceff" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function MicIcon(props: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M6 11a6 6 0 0 0 12 0M12 17v4M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {props.off ? <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /> : null}
    </svg>
  );
}
