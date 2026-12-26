/** The way in: the code of the terminal becomes a session. The page keeps neither of them where a script could read it later. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiFailed, signIn } from "../api/client.ts";
import { useNewSession } from "../api/session.ts";
import { isInWindow } from "../api/sign-in-address.ts";
import { NAME } from "../ui/name.ts";
import { Button, Wrong } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";

/**
 * `handed` is the code that the address gave: it signs in once, as if somebody had typed it, and a wrong one shows this form.
 * `onUsed` tells the page that the code is spent, so that no form drawn later sends it again.
 */
export function SignIn({ handed = null, onUsed }: { handed?: string | null; onUsed?: () => void }) {
  const words = useWords();
  const setSession = useNewSession();
  const field = useRef<HTMLInputElement>(null);
  const asked = useRef(false);
  const [code, setCode] = useState("");
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    document.title = `${words.signIn.title} · ${NAME}`;
    field.current?.focus();
  }, [words]);

  const enter = useCallback(
    async (typed: string) => {
      if (isBusy) return;
      setError(null);
      if (typed.trim() === "") {
        setProblem(words.signIn.empty);
        field.current?.focus();
        return;
      }
      setBusy(true);
      try {
        setSession(await signIn(typed.trim()));
      } catch (why) {
        setBusy(false);
        if (why instanceof ApiFailed && (why.status === 401 || why.status === 400)) {
          setProblem(words.signIn.wrong);
          // A code works once, so nothing of a wrong one is worth keeping.
          setCode("");
        } else if (why instanceof ApiFailed && why.status === 429) setProblem(words.signIn.tooMany);
        else setError(why);
        field.current?.focus();
      }
    },
    [isBusy, words, setSession],
  );

  // The code of the address is used once: the ref holds however often this form's effects run in development, and the page no longer offers it.
  useEffect(() => {
    if (handed === null || asked.current) return;
    asked.current = true;
    onUsed?.();
    void enter(handed);
  }, [handed, enter, onUsed]);

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void enter(code);
      }}
      className="space-y-5 rounded-lg border border-subtle bg-surface p-5 sm:p-7"
    >
      <h1 className="text-2xl font-semibold tracking-tight">{words.signIn.title}</h1>
      <p className="text-secondary">{words.signIn.about}</p>
      <div className="space-y-1.5">
        <label htmlFor="code" className="block font-medium">
          {words.signIn.code}
        </label>
        <input
          ref={field}
          id="code"
          name="code"
          type="text"
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setProblem(null);
          }}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={64}
          aria-invalid={problem !== null}
          aria-describedby="code-hint code-problem"
          className="min-h-11 w-full rounded-md border border-control bg-canvas px-3 font-mono text-lg tracking-widest uppercase"
        />
        <p id="code-hint" className="text-sm text-muted">
          {isInWindow() ? words.signIn.windowHint : words.signIn.hint(NAME)}
        </p>
        <p id="code-problem" role="alert" className="text-fail">
          {problem}
        </p>
      </div>
      <Button type="submit" look="main" isBusy={isBusy}>
        {isBusy ? words.signIn.entering : words.signIn.enter}
      </Button>
      {error !== null && <Wrong error={error} />}
    </form>
  );
}
