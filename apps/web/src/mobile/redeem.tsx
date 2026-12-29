/** The code that pairs this phone with the computer: four words from the Devices page of the Studio, and a name for the phone. */
import { type FormEvent, useId, useRef, useState } from "react";
import { call, keepToken, PhoneFailed, Unreachable } from "./api.ts";
import { useLive, type WhyKey } from "./context.ts";
import { State } from "./icons.tsx";
import { isTrusted, useTrusted } from "./trust.ts";
import type { Words } from "./words.ts";

interface Redeemed {
  readonly device: { readonly device_id: string; readonly name: string };
  readonly csrf_token: string;
}

export function Redeem({
  why,
  brought,
  onPaired,
}: {
  readonly why: WhyKey | null;
  /** The four words that the picture on the computer has brought, or null. The person still presses the button. */
  readonly brought: string | null;
  readonly onPaired: () => void;
}) {
  const { words } = useLive();
  const trusted = useTrusted();
  // Only the address of the home network pairs a phone, and it is always https. The one of this computer is not.
  const isHere = location.protocol !== "https:";
  const wordsId = useId();
  const nameId = useId();
  const [typed, setTyped] = useState(brought ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // Counts a press at once, so a second press before the screen is drawn again sends nothing more.
  const inFlight = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const code = typed.trim();
    if (code === "") {
      setProblem(words.codeMissing);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try {
      // The four words go to nobody who may be somebody else.
      if (!(await isTrusted())) return;
      const paired = await call<Redeemed>("POST", "/devices/pair/redeem", {
        words: code,
        // The computer lists each phone by a name, so one without a name gets the usual word.
        name: name.trim() === "" ? words.phoneName : name.trim(),
      });
      keepToken(paired.csrf_token);
      onPaired();
    } catch (error) {
      setProblem(explain(error, words));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="body">
      <section className="card" aria-labelledby={`${wordsId}-title`}>
        <h2 id={`${wordsId}-title`}>{words.redeemTitle}</h2>
        <p className="note">{words.redeemIntro}</p>
        {why !== null ? (
          <State sign="warn" role="alert">
            {why === "signedOut" ? words.signedOut : words.unreachable}
          </State>
        ) : null}
        {brought !== null ? <State sign="ok">{words.broughtWords}</State> : null}
        {isHere ? <State sign="warn">{words.notHere}</State> : null}
        {isHere || window.isSecureContext ? null : <State sign="warn">{words.needsHttps}</State>}
        {trusted ? null : (
          <State sign="fail" role="alert">
            {words.untrusted}
          </State>
        )}
        <form onSubmit={(event) => void pair(event)} className="field" noValidate>
          <div className="field">
            <label htmlFor={wordsId}>{words.wordsLabel}</label>
            <input
              id={wordsId}
              name="words"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              aria-describedby={`${wordsId}-help`}
              maxLength={200}
            />
            <p className="help" id={`${wordsId}-help`}>
              {words.wordsHelp}
            </p>
          </div>
          <div className="field">
            <label htmlFor={nameId}>{words.nameLabel}</label>
            <input
              id={nameId}
              name="name"
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-describedby={`${nameId}-help`}
              maxLength={100}
            />
            <p className="help" id={`${nameId}-help`}>
              {words.nameHelp}
            </p>
          </div>
          {problem !== null ? (
            <State sign="fail" role="alert">
              {problem}
            </State>
          ) : null}
          <div>
            <button type="submit" className="primary" disabled={busy || !trusted || isHere}>
              {busy ? words.pairing : words.pair}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

/** What the page says for a refusal. The server's own words are in English only, so the page says its own. */
function explain(error: unknown, words: Words): string {
  if (error instanceof Unreachable) return words.unreachable;
  if (error instanceof PhoneFailed) {
    if (error.code === "ERR_TOO_MANY") return words.tooManyCodes;
    if (error.code === "ERR_PAIRING") return words.wrongCode;
    if (error.status === 503) return words.noKernel;
  }
  return words.pairedFailed;
}
