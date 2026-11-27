import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { ClientEvent, Confirmation, PageConfig, ServerEvent } from "../../src/protocol.js";
import { Player, startMicrophone } from "./audio.js";
import { setLabels, t, toolLabel } from "./i18n.js";

type Phase = "idle" | "connecting" | "live" | "closed";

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
        setAsks((current) => [...current, event.confirmation]);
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || phase !== "live") return;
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
      : phase === "live"
        ? micOn
          ? t.ready
          : t.muted
        : phase === "closed"
          ? t.closed
          : t.idle;

  return (
    <div className="shell" style={{ "--who": `${Math.max(4.5, config.name.length * 0.62).toFixed(2)}rem` } as React.CSSProperties}>
      <header className="bar">
        <h1>{config.name}</h1>
        <p className={`status status-${phase}`} role="status">
          <span className="dot" aria-hidden="true" />
          {statusText}
        </p>
        {phase === "live" || phase === "connecting" ? (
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
          <ConfirmCard key={ask.id} ask={ask} onAnswer={answer} voice={config.voiceConfirm && asks.length === 1} />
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
        <button
          type="button"
          className={`mic${micOn ? " mic-on" : ""}`}
          style={{ "--level": level.toFixed(2) } as React.CSSProperties}
          onClick={phase === "live" || phase === "connecting" ? (micOn ? muteMic : startMic) : start}
          aria-pressed={micOn}
          aria-label={phase === "live" || phase === "connecting" ? (micOn ? t.mute : t.unmute) : t.start}
        >
          <MicIcon off={!micOn && (phase === "live" || phase === "connecting")} />
        </button>
        <form className="type" onSubmit={submit}>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t.typePlaceholder}
            disabled={phase !== "live"}
            aria-label={t.typePlaceholder}
          />
          <button type="submit" className="quiet" disabled={phase !== "live" || !draft.trim()}>
            {t.send}
          </button>
        </form>
      </footer>
    </div>
  );
}

function ConfirmCard(props: { ask: Confirmation; voice: boolean; onAnswer: (id: string, approve: boolean) => void }) {
  const { ask, voice, onAnswer } = props;
  const entries = Object.entries(ask.args);
  return (
    <section className="card" aria-label={t.confirmTitle}>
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
        <p className="muted">{voice ? t.sayIt : t.sayItOff}</p>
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

function MicIcon(props: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M6 11a6 6 0 0 0 12 0M12 17v4M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      {props.off ? <path d="M4 4l16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /> : null}
    </svg>
  );
}
