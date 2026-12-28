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
type Told = keyof Words["away"]["told"] | { readonly battery: number | null };

export function AwaySwitch({ away, onDone }: { readonly away: Away; readonly onDone: () => void }) {
  const { words, acts, withdrawn } = useLive();
  const [isAsked, setAsked] = useState(false);
  const [isSending, setSending] = useState(false);
  const [told, setTold] = useState<Told | null>(null);
  const why = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const wasAsked = useRef(false);
  useEffect(() => {
    // The question takes the place of the button and gives it back, so the focus goes along.
    if (isAsked || wasAsked.current) button.current?.focus();
    wasAsked.current = isAsked;
  }, [isAsked]);
  if (acts !== true) return acts === false ? <p className="help">{words.away.readsOnly}</p> : null;

  const send = async (enabled: boolean): Promise<void> => {
    if (isSending) return;
    setSending(true);
    setTold(null);
    try {
      const done = await call<PhoneAway>("POST", "/mobile/away", {
        command_id: newCommand(),
        enabled,
      });
      if (done.refused !== null) setTold({ battery: done.refused.battery_percent });
      else setTold(done.is_on ? "on" : "off");
    } catch (failure) {
      if (isWithdrawn(failure)) return withdrawn("signedOut");
      setTold(didNothing(failure) ? "refused" : "unknown");
    } finally {
      setSending(false);
      setAsked(false);
      onDone();
    }
  };

  return (
    <>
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
              {words.away.onWhy}
            </p>
          )}
          <button
            type="button"
            ref={button}
            aria-describedby={away.is_on ? undefined : why}
            disabled={isSending}
            onClick={() => (away.is_on ? setAsked(true) : void send(true))}
          >
            {isSending ? words.sending : away.is_on ? words.away.off : words.away.on}
          </button>
        </>
      )}
      {/* It is there before its words are, or a screen reader does not say them. */}
      <div role="status" className="told">
        {told === null ? null : typeof told === "string" ? (
          <State sign={told === "on" || told === "off" ? "ok" : "warn"}>
            {words.away.told[told]}
          </State>
        ) : (
          <State sign="warn">{words.away.battery(told.battery)}</State>
        )}
      </div>
    </>
  );
}
