/** Small parts that several views share. */
import type { ComponentProps, ReactNode } from "react";
import { useState } from "react";
import { ApiFailed, Unreachable } from "../api/client.ts";
import { useWords } from "../words/index.ts";
import { linkTo } from "./address.ts";
import { Icon, type Sign } from "./icons.tsx";
import { plain } from "./text.ts";

type Look = "main" | "usual" | "danger" | "quiet";

const LOOKS: Readonly<Record<Look, string>> = {
  main: "bg-amber text-on-amber border-amber hover:bg-amber-hover hover:border-amber-hover font-semibold",
  usual: "bg-surface text-primary border-control hover:bg-elevated",
  danger: "bg-surface text-fail border-fail hover:bg-elevated font-semibold",
  quiet: "bg-transparent text-secondary border-transparent hover:bg-elevated hover:text-primary",
};

const shapeOf = (look: Look, isSmall: boolean): string =>
  `inline-flex max-w-full items-center justify-center gap-2 rounded-md border text-start ${isSmall ? "min-h-8 px-2.5 py-1 text-sm" : "min-h-11 px-4 py-2"} ${LOOKS[look]}`;

/** A way to another page that looks like a button. It stays a link, so it can be opened in another tab as well. */
export function LinkButton({
  to,
  look = "usual",
  isSmall = false,
  children,
}: {
  to: string;
  look?: Look;
  isSmall?: boolean;
  children: ReactNode;
}) {
  return (
    <a {...linkTo(to)} className={shapeOf(look, isSmall)}>
      {children}
    </a>
  );
}

interface ButtonProps extends Omit<ComponentProps<"button">, "disabled"> {
  readonly look?: Look;
  readonly sign?: Sign;
  readonly isSmall?: boolean;
  /**
   * It does nothing now. The button is not disabled for the browser, because that would throw away the focus of whoever has just pressed
   * it.
   */
  readonly isBusy?: boolean;
}

export function Button({
  look = "usual",
  sign,
  isSmall = false,
  isBusy = false,
  className = "",
  children,
  onClick,
  ...rest
}: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-disabled={isBusy}
      onClick={(event) => {
        if (isBusy) event.preventDefault();
        else onClick?.(event);
      }}
      className={`${shapeOf(look, isSmall)} ${isBusy ? "opacity-70" : ""} ${className}`}
    >
      {sign !== undefined && <Icon sign={sign} />}
      <span className="min-w-0">{children}</span>
    </button>
  );
}

export type Tone = "quiet" | "good" | "bad" | "warn";
export const TONES: Readonly<Record<Tone, string>> = {
  quiet: "text-secondary",
  good: "text-pass",
  bad: "text-fail",
  warn: "text-warn",
};

/** A state: always a sign and words, and the color only underlines them. */
export function State({
  sign,
  tone,
  isAtWork = false,
  children,
}: {
  sign: Sign;
  tone: Tone;
  isAtWork?: boolean;
  children: ReactNode;
}) {
  return (
    <span className={`inline-flex items-baseline gap-1.5 ${TONES[tone]}`}>
      <Icon sign={sign} className={`translate-y-[0.15em] ${isAtWork ? "works" : ""}`} />
      <span>{children}</span>
    </span>
  );
}

export function Notice({
  tone,
  sign,
  title,
  className = "",
  children,
  ...rest
}: {
  tone: Tone;
  sign: Sign;
  title: ReactNode;
  children?: ReactNode;
} & Omit<ComponentProps<"div">, "title">) {
  return (
    <div
      {...rest}
      className={`rounded-md border bg-surface p-4 ${tone === "bad" ? "border-fail" : tone === "warn" ? "border-warn" : tone === "good" ? "border-pass" : "border-strong"} ${className}`}
    >
      <p className={`flex items-baseline gap-2 font-semibold ${TONES[tone]}`}>
        <Icon sign={sign} className="translate-y-[0.15em]" />
        <span>{title}</span>
      </p>
      {children !== undefined && (
        <div className="mt-2 space-y-3 ps-6 text-secondary">{children}</div>
      )}
    </div>
  );
}

/** What has gone wrong, in words of the page where it has some, and the stable code for whoever wants to look it up. */
export function Wrong({
  error,
  title,
  onAgain,
}: {
  error: unknown;
  title?: string;
  onAgain?: () => void;
}) {
  const words = useWords();
  const { message, code } = wordsOf(error, words.wrong.codes);
  return (
    <Notice role="alert" tone="bad" sign="warn" title={title ?? words.wrong.title}>
      <p>{message === "" ? words.wrong.page : message}</p>
      {code !== "" && (
        <p className="text-sm text-muted">
          {words.wrong.code}: <code>{code}</code>
        </p>
      )}
      {onAgain !== undefined && (
        <Button sign="again" onClick={onAgain}>
          {words.again}
        </Button>
      )}
    </Notice>
  );
}

function wordsOf(
  error: unknown,
  codes: Readonly<Record<string, string>>,
): { message: string; code: string } {
  if (!(error instanceof ApiFailed || error instanceof Unreachable))
    return { message: "", code: "" };
  return { message: codes[error.code] ?? plain(error.message), code: error.code };
}

/** A line for the terminal that one can copy. It holds no secret: only the name of the program and the ID of a run. */
export function CommandLine({ children }: { children: string }) {
  const words = useWords();
  const [state, setState] = useState<"new" | "copied" | "refused">("new");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(children);
      setState("copied");
    } catch {
      // intentionally ignored: the browser does not allow it, and the words of the button say what to do instead
      setState("refused");
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 rounded bg-elevated px-2 py-1 text-sm text-primary select-all">
        {children}
      </code>
      <Button isSmall look="quiet" sign="copy" onClick={() => void copy()}>
        {words.copy}
        <span className="sr-only">: {children}</span>
      </Button>
      <span role="status" className="text-sm text-secondary">
        {state === "copied" ? words.copied : state === "refused" ? words.cannotCopy : ""}
      </span>
    </span>
  );
}

/** Text that scrolls inside of its own box. The keyboard has to reach the box, and its name says what is in it. */
export function Box({
  label,
  className = "",
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls has to be reached with the keyboard
      tabIndex={0}
      className={`overflow-auto ${className}`}
    >
      {children}
    </section>
  );
}

export function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1.5 sm:grid-cols-[max-content_minmax(0,1fr)]">
      {children}
    </dl>
  );
}

export function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-sm text-muted sm:pt-0.5">{name}</dt>
      <dd className="mb-2 min-w-0 text-primary sm:mb-0">{children}</dd>
    </>
  );
}
