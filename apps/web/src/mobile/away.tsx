/**
 * The switch of away mode on the phone (plan §13 "Away mode"): on for ten hours, or off. The phone names no time and no other work, and it gets no
 * right by it. Whoever ends a mode ends also the time and the limits that were chosen at the computer, so an off asks first.
 */
import type { PhoneAway, PhoneStatus } from "@harness/bff/wire";
import { useEffect, useId, useRef, useState } from "react";
import { call, didNothing, isWithdrawn, newCommand } from "./api.ts";
import { useLive } from "./context.ts";
import { State } from "./icons.tsx";
import type { Words } from "./words.ts";

type Away = NonNullable<PhoneStatus["away"]>;
/** What a press has done, and the state that the page showed then. */
interface Told {
  readonly says: keyof Words["away"]["told"] | { readonly battery: number | null };
  readonly at: Away;
}

/** What was said about a press holds until a later look says something else: the time, the battery or somebody at the computer can end the mode. */
function isOver({ says, at }: Told, away: Away): boolean {
  if (at === away || says === "refused" || says === "unknown") return false;
  return away.is_on !== (says === "on");
}

interface Given {
  readonly away: Away;
  /** Whether the lasting program runs, as far as anybody knows. */
  readonly hasProgram: boolean;
  readonly onDone: () => void;
}

export function AwaySwitch({ away, hasProgram, onDone }: Given) {
  const { words, acts, withdrawn } = useLive();
  const [isAsked, setAsked] = useState(false);
  const [isSending, setSending] = useState(false);
  const [told, setTold] = useState<Told | null>(null);
  const why = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const wasAsked = useRef(false);
  const shown = useRef(away);
  shown.current = away;
  // The question was about a mode that is over, so it does not wait for the next one.
  if (isAsked && !away.is_on) setAsked(false);
  useEffect(() => {
    // The question takes the place of the button and gives it back, so the focus goes along.
    if (isAsked || wasAsked.current) button.current?.focus();
    wasAsked.current = isAsked;
  }, [isAsked]);
  const facts = away.is_on ? (
    <>
      {away.keeps_awake ? null : <p className="note">{words.away.notAwake}</p>}
      {away.may_run.includes("cron") ? null : <p className="note">{words.away.jobsWait}</p>}
      {hasProgram ? null : <p className="note">{words.away.noProgram}</p>}
    </>
  ) : null;
  if (acts !== true)
    return (
      <>
        {facts}
        {acts === false ? <p className="help">{words.away.readsOnly}</p> : null}
      </>
    );

  const send = async (enabled: boolean): Promise<void> => {
    if (isSending) return;
    setSending(true);
    setTold(null);
    const tell = (says: Told["says"]) => setTold({ says, at: shown.current });
    try {
      const done = await call<PhoneAway>("POST", "/mobile/away", {
        command_id: newCommand(),
        enabled,
      });
      if (done.refused !== null) tell({ battery: done.refused.battery_percent });
      else tell(done.is_on ? "on" : "off");
    } catch (failure) {
      if (isWithdrawn(failure)) return withdrawn("signedOut");
      tell(didNothing(failure) ? "refused" : "unknown");
    } finally {
      setSending(false);
      setAsked(false);
      onDone();
    }
  };

  const { stays, jobs, noProgram, noRight } = words.away;
  const says = told === null || isOver(told, away) ? null : told.says;
  return (
    <>
      {facts}
      {away.is_on && isAsked ? (
        <>
          <p id={why}>{words.away.offWhy}</p>
          <div className="row">
            <button
              type="button"
              aria-describedby={why}
              disabled={isSending}
              onClick={() => void send(false)}
            >
              {isSending ? words.sending : words.away.offYes}
            </button>
            <button
              type="button"
              ref={button}
              aria-describedby={why}
              onClick={() => setAsked(false)}
            >
              {words.away.offNo}
            </button>
          </div>
        </>
      ) : (
        <>
          {away.is_on ? null : (
            <p id={why} className="help">
              {[stays, hasProgram ? jobs : noProgram, noRight].join(" ")}
            </p>
          )}
          <button
            type="button"
            ref={button}
            aria-describedby={away.is_on ? undefined : why}
            // Not `disabled`: whoever pressed it with a key would lose their place on the page.
            aria-disabled={isSending}
            onClick={() => {
              if (isSending) return;
              if (away.is_on) setAsked(true);
              else void send(true);
            }}
          >
            {isSending ? words.sending : away.is_on ? words.away.off : words.away.on}
          </button>
        </>
      )}
      {/* It is there before its words are, or a screen reader does not say them. */}
      <div role="status" className="told">
        {says === null ? null : typeof says === "string" ? (
          <State sign={says === "on" || says === "off" ? "ok" : "warn"}>
            {words.away.told[says]}
          </State>
        ) : (
          <State sign="warn">{words.away.battery(says.battery)}</State>
        )}
      </div>
    </>
  );
}
