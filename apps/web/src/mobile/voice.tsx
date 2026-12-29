/**
 * Voice on the phone (plan H15): one large button to hold while speaking, a minute at most, a live picture of the sound, and the words to
 * check in the same field in which a person can always write. Nothing is sent before the person presses the button for it.
 */
import type { Heard } from "@harness/bff/wire";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { call, HEAR_MS, isWithdrawn, newCommand } from "./api.ts";
import { Listed, openOf, type Talk } from "./chat.tsx";
import { Composer } from "./composer.tsx";
import { useLive } from "./context.ts";
import { Icon, State } from "./icons.tsx";
import { canRecord, type NoMicrophone, Recording, Refused } from "./recorder.ts";
import { useTrusted } from "./trust.ts";
import { base64Of } from "./wav.ts";
import type { Words } from "./words.ts";

/** A press shorter than this is a tap: the recording goes on until the next one. Whoever cannot hold a button speaks this way. */
const TAP_MS = 400;
const SHORTEST_S = 0.5;
/** So many pieces of the sound stand in the picture. */
const BARS = 40;

type Notice =
  | NoMicrophone
  | "voiceShort"
  | "voiceLeft"
  | "voiceOff"
  | "voiceLong"
  | "voiceNothing"
  | "voiceFailed"
  | "voiceCheck";
type Phase = "idle" | "opening" | "recording" | "hearing";

/** The codes of the voice program for which the page has words of its own. Every other one says that voice does not work now. */
const CODES: Readonly<Record<string, Notice>> = {
  ERR_VOICE_OFF: "voiceOff",
  ERR_VOICE_LONG: "voiceLong",
  ERR_VOICE_SILENT: "voiceNothing",
};

export function Voice({ talk, onSent }: { readonly talk: Talk; readonly onSent: () => void }) {
  const { words, acts } = useLive();
  const session = openOf(talk);
  return (
    <section aria-labelledby="voice-title" className="stack">
      <h2 id="voice-title">{words.voiceTitle}</h2>
      <Listed talk={talk} />
      {acts === true ? <Recorder talk={talk} /> : null}
      {session === undefined ? null : (
        <Composer
          draft={talk.draft}
          sessionId={session.session_id}
          label={words.voiceText}
          onSent={onSent}
        />
      )}
    </section>
  );
}

function Recorder({ talk }: { readonly talk: Talk }) {
  const { words, withdrawn, link } = useLive();
  const [phase, setPhase] = useState<Phase>("idle");
  const trusted = useTrusted();
  const mayRecord = canRecord() && trusted;
  const [said, setNotice] = useState<Notice | null>(canRecord() ? null : "needsHttps");
  const notice = trusted ? said : "untrusted";
  const [bars, setBars] = useState<readonly number[]>([]);
  const [seconds, setSeconds] = useState(0);
  const recording = useRef<Recording | null>(null);
  /** The press that began it: when, and whether the finger is off again. `null` while nothing is recorded or opened. */
  const press = useRef<{ readonly at: number; isUp: boolean; isTap: boolean } | null>(null);
  const isGone = useRef(false);
  const { draft } = talk;
  const latest = useRef(draft);
  latest.current = draft;

  // Whoever leaves the tab or the page takes the microphone along: what was said by then is thrown away and sent nowhere.
  useEffect(() => {
    isGone.current = false;
    const drop = (): void => {
      recording.current?.drop();
      recording.current = null;
      press.current = null;
    };
    const left = (): void => {
      if (document.visibilityState !== "hidden" || press.current === null) return;
      drop();
      setPhase("idle");
      setNotice("voiceLeft");
    };
    document.addEventListener("visibilitychange", left);
    return () => {
      isGone.current = true;
      document.removeEventListener("visibilitychange", left);
      drop();
    };
  }, []);

  async function begin(): Promise<void> {
    const mine = { at: performance.now(), isUp: false, isTap: false };
    press.current = mine;
    setNotice(null);
    setBars([]);
    setSeconds(0);
    setPhase("opening");
    try {
      const made = await Recording.begin(
        (loud, now) => {
          setBars((before) => [...before.slice(1 - BARS), loud]);
          setSeconds(now);
        },
        () => void end(),
      );
      // The question of the browser for the microphone takes the finger off the button. What came before the yes is no recording.
      if (isGone.current || press.current !== mine || (mine.isUp && !mine.isTap)) {
        made.drop();
        if (!isGone.current && press.current === mine) {
          press.current = null;
          setPhase("idle");
          setNotice("voiceShort");
        }
        return;
      }
      recording.current = made;
      setPhase("recording");
    } catch (error) {
      if (isGone.current) return;
      press.current = null;
      setPhase("idle");
      setNotice(error instanceof Refused ? error.why : "voiceNoMicrophone");
    }
  }

  async function end(): Promise<void> {
    const made = recording.current;
    recording.current = null;
    press.current = null;
    if (made === null) {
      // The second tap came while the microphone still opened: `begin` lets go of it, and nothing was recorded.
      setPhase("idle");
      return;
    }
    const length = made.seconds;
    const sound = made.end();
    if (length < SHORTEST_S) {
      setPhase("idle");
      setNotice("voiceShort");
      return;
    }
    setPhase("hearing");
    try {
      const heard = await call<Heard>(
        "POST",
        "/voice/transcribe",
        { command_id: newCommand(), sound: base64Of(sound) },
        undefined,
        HEAR_MS,
      );
      if (heard.kind === "write") setNotice(CODES[heard.code] ?? "voiceFailed");
      else if (heard.text.trim() === "") setNotice("voiceNothing");
      else {
        // What the person has written stays. The words that were heard come after it.
        const { text, setText } = latest.current;
        setText(text.trim() === "" ? heard.text : `${text.trimEnd()}\n${heard.text}`);
        setNotice("voiceCheck");
      }
    } catch (error) {
      if (isWithdrawn(error)) {
        withdrawn("signedOut");
        return;
      }
      setNotice("voiceFailed");
    }
    if (!isGone.current) setPhase("idle");
  }

  const down = (): void => {
    if (phase === "hearing") return;
    // The second tap ends what the first one began.
    if (press.current !== null) {
      if (press.current.isTap) void end();
      return;
    }
    void begin();
  };
  const up = (): void => {
    const mine = press.current;
    if (mine === null || mine.isUp) return;
    mine.isUp = true;
    mine.isTap = performance.now() - mine.at < TAP_MS;
    // While the microphone still opens there is nothing to end: `begin` sees that the finger is off.
    if (!mine.isTap && recording.current !== null) void end();
  };

  const isOn = phase === "recording";
  const isTap = press.current?.isTap === true;
  return (
    <div className="card voice">
      <Wave bars={bars} />
      <p className="help">{words.voiceTime(clockOf(seconds))}</p>
      <button
        type="button"
        className={isOn ? "talk is-on" : "talk"}
        // Never while it records: whoever holds it must be able to end it.
        disabled={phase === "hearing" || (phase === "idle" && (link !== "online" || !mayRecord))}
        aria-describedby="voice-how"
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
          if (event.button !== 0) return;
          // The finger may leave the button while it holds: the recording ends when it goes up, wherever that is.
          event.currentTarget.setPointerCapture(event.pointerId);
          down();
        }}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          // A screen reader presses without a finger: that is a tap.
          if (event.detail !== 0) return;
          down();
          up();
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat) down();
        }}
        onKeyUp={(event: KeyboardEvent) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          up();
        }}
      >
        <Icon sign="voice" />
        {labelOf(phase, isTap, words)}
      </button>
      <div role="status">
        {phase === "hearing" ? <State sign="wait">{words.voiceHearing}</State> : null}
        {phase === "idle" && notice !== null ? (
          <State sign={notice === "voiceCheck" ? "ok" : "warn"}>{words[notice]}</State>
        ) : null}
      </div>
      <p className="note" id="voice-how">
        {words.voiceHow}
      </p>
    </div>
  );
}

const labelOf = (phase: Phase, isTap: boolean, words: Words): string => {
  if (phase === "opening") return words.voiceOpening;
  if (phase !== "recording") return words.voiceHold;
  return isTap ? words.voiceTap : words.voiceRelease;
};

const clockOf = (seconds: number): string => {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/** How loud the last pieces were. The time next to it says the same to whoever does not see it. */
function Wave({ bars }: { readonly bars: readonly number[] }) {
  const height = 32;
  return (
    <svg className="wave" aria-hidden="true" viewBox={`0 0 ${BARS * 4} ${height}`}>
      {Array.from({ length: BARS }, (_, at) => {
        const tall = Math.max(1, (bars[bars.length - BARS + at] ?? 0) * height);
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: the places of the picture never move
            key={at}
            x={at * 4}
            y={(height - tall) / 2}
            width={2.5}
            height={tall}
          />
        );
      })}
    </svg>
  );
}
