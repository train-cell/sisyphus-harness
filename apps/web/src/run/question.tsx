/** One question and its answer. Everything that a yes covers stands here before the buttons (plan H13 "Review flow"). */
import type { Question, Run } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { useNow } from "./data.ts";
import type { Card, Deciding, Step } from "./decide.ts";
import { useFormat } from "./format.ts";
import { Icon, type Sign } from "./icons.tsx";
import { Box, Button, Fact, Facts, Notice, State, type Tone, Wrong } from "./parts.tsx";
import { exposed, exposedName, plain } from "./text.ts";
import type { Checked } from "./timeline.ts";
import { useWords, type Words } from "./words/index.ts";

interface QuestionsProps {
  readonly run: Run;
  readonly deciding: Deciding;
  readonly checks: readonly Checked[];
  /** How many files are different, or null while nobody knows. */
  readonly files: number | null;
  /** The clock of the server at the last look. */
  readonly now: string;
  readonly onSeeChanges: () => void;
}

export function Questions({ run, deciding, checks, files, now, onSeeChanges }: QuestionsProps) {
  const words = useWords();
  const { cards } = deciding;
  // The clock of this browser can be wrong. What counts is how far it is from the one of the server.
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(Date.parse(now) - Date.now()), [now]);
  const open = cards.filter(({ step }) => step.at !== "settled");
  const settled = cards.filter(({ step }) => step.at === "settled").slice(-1);
  if (open.length === 0 && settled.length === 0) return null;
  return (
    <section aria-labelledby="questions" className="space-y-4">
      <h2 id="questions" tabIndex={-1} className="text-lg font-semibold">
        {open.length === 0 ? words.details.answers : words.question.many(open.length)}
      </h2>
      {settled.map((card) => (
        <Settled key={card.question.approval_id} card={card} />
      ))}
      {open.map(({ question, step }) => (
        <Asked
          key={question.approval_id}
          run={run}
          question={question}
          step={step}
          deciding={deciding}
          checks={checks}
          files={files}
          offset={offset}
          onSeeChanges={onSeeChanges}
        />
      ))}
    </section>
  );
}

interface AskedProps extends Omit<QuestionsProps, "now"> {
  readonly question: Question;
  readonly step: Step;
  readonly offset: number;
}

function Asked({ run, question, step, deciding, checks, files, offset, onSeeChanges }: AskedProps) {
  const words = useWords();
  const format = useFormat();
  const now = useNow(true) + offset;
  const left = Date.parse(question.expires_at_utc) - now;
  const isTooOld = left <= 0;
  const id = `question-${question.approval_id}`;
  const command = commandOf(question);
  const shown = exposed(command ?? question.summary);
  const isBusy = step.at === "sending" || step.at === "uncertain" || isTooOld;
  const answer = (word: "approve" | "deny") => () => void deciding.decide(question, word);
  return (
    <article
      aria-labelledby={id}
      className="space-y-4 rounded-lg border-2 border-warn bg-surface p-4 sm:p-5"
    >
      <h3 id={id} className="flex items-baseline gap-2 font-semibold">
        <Icon sign="ask" className="translate-y-[0.15em] text-warn" />
        {words.question.kinds[question.kind] ?? words.question.otherKind}
      </h3>
      {/* As high as its text. A box that ends before the command does would hide the rest of what the yes allows. */}
      <Box label={words.question.command} className="rounded-md border border-strong bg-canvas">
        <pre className="p-3 font-mono whitespace-pre-wrap">{shown}</pre>
      </Box>
      {shown !== (command ?? question.summary) && (
        <p>
          <State sign="warn" tone="bad">
            {words.question.hidden}
          </State>
        </p>
      )}
      <Facts>
        <Fact name={words.question.where}>
          <span className="font-mono text-sm">{exposedName(question.target)}</span>
        </Fact>
        <Fact name={words.question.may}>
          {question.scopes.map((one) => words.scopes[one] ?? plain(one)).join(", ")}
        </Fact>
        {openedOf(question).length > 0 && (
          <Fact name={words.question.with}>
            <span className="font-mono text-sm">
              {openedOf(question).map(exposedName).join(", ")}
            </span>
          </Fact>
        )}
        <Fact name={words.question.changes}>{scopeText(question, words)}</Fact>
        {typeof question.payload.wall_ms === "number" && (
          <Fact name={words.question.longest}>{format.duration(question.payload.wall_ms)}</Fact>
        )}
        <Fact name={words.question.expires}>
          <span className={left < 60_000 ? "font-semibold text-warn" : ""}>
            {format.time(question.expires_at_utc)} (
            {words.question.remaining(format.duration(Math.max(0, left)))})
          </span>
        </Fact>
        <Fact name={words.question.code}>
          <span className="font-mono">{question.short_code}</span>{" "}
          <span className="text-sm text-muted">{words.question.codeHint}</span>
        </Fact>
        <Fact name={words.question.evidence}>
          <Evidence run={run} checks={checks} files={files} onSeeChanges={onSeeChanges} />
        </Fact>
      </Facts>
      <details className="group text-sm">
        <summary className="inline-flex min-h-8 items-center gap-1.5 text-secondary hover:text-primary">
          <Icon sign="open" className="group-open:rotate-90" />
          {words.question.exact}
        </summary>
        <Box
          label={words.question.exact}
          className="mt-1 max-h-72 rounded-md border border-subtle bg-canvas"
        >
          <pre className="p-3 font-mono whitespace-pre-wrap">
            {exposed(JSON.stringify(exactOf(question), null, 2))}
          </pre>
        </Box>
      </details>
      <p className="text-sm text-secondary">{words.question.onlyThis}</p>
      <Note step={step} isTooOld={isTooOld} look={deciding.look} />
      <div className="flex flex-wrap gap-3">
        <Button
          look="main"
          sign="check"
          isBusy={isBusy}
          aria-describedby={id}
          onClick={answer("approve")}
        >
          {step.at === "sending" && step.word === "approve"
            ? words.question.allowing
            : words.question.allow}
        </Button>
        <Button sign="cross" isBusy={isBusy} aria-describedby={id} onClick={answer("deny")}>
          {step.at === "sending" && step.word === "deny"
            ? words.question.denying
            : words.question.deny}
        </Button>
      </div>
    </article>
  );
}

function Note({
  step,
  isTooOld,
  look,
}: {
  step: Step;
  isTooOld: boolean;
  look: () => Promise<unknown>;
}) {
  const words = useWords();
  if (step.at === "refused") return <Wrong error={step.error} title={words.question.failed} />;
  if (step.at === "uncertain")
    return (
      <Notice role="alert" tone="warn" sign="ask" title={words.question.uncertain}>
        <Button sign="again" onClick={() => void look()}>
          {words.question.checkNow}
        </Button>
      </Notice>
    );
  const note = isTooOld
    ? words.question.expired
    : step.at === "open" && step.note !== null
      ? words.question[step.note]
      : null;
  if (note === null) return null;
  return <Notice role="alert" tone="warn" sign="warn" title={note} />;
}

/** How things stand before the answer: checks that failed or did not run, and the files that are different already. */
function Evidence({
  run,
  checks,
  files,
  onSeeChanges,
}: Omit<AskedProps, "question" | "step" | "deciding" | "offset">) {
  const words = useWords();
  const bad = checks.filter(({ outcome }) => outcome !== "passed");
  const wanted = run.contract.acceptance_checks;
  return (
    <div className="space-y-1">
      {checks.length === 0 ? (
        <p>
          <State sign="clock" tone="quiet">
            {words.question.noChecks} ({wanted.length})
          </State>
        </p>
      ) : bad.length === 0 ? (
        <p>
          <State sign="check" tone="good">
            {words.question.checksGood(checks.length)}
          </State>
        </p>
      ) : (
        <p>
          <State sign="cross" tone="bad">
            {words.question.checksBad(bad.length)}: {bad.map(({ name }) => name).join(", ")}
          </State>
        </p>
      )}
      {files !== null && (
        <p className="flex flex-wrap items-center gap-x-2">
          {words.question.filesSoFar(files)}
          {files > 0 && (
            <Button isSmall look="quiet" sign="files" onClick={onSeeChanges}>
              {words.question.seeChanges}
            </Button>
          )}
        </p>
      )}
    </div>
  );
}

const HOWS: Readonly<Record<string, readonly [Sign, Tone]>> = {
  allowed: ["check", "good"],
  denied: ["cross", "quiet"],
  expired: ["clock", "warn"],
  elsewhere: ["person", "quiet"],
  gone: ["skip", "warn"],
};

function Settled({ card: { question, step, isMine } }: { card: Card }) {
  const words = useWords();
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (isMine) line.current?.focus();
  }, [isMine]);
  if (step.at !== "settled") return null;
  const { how, answer } = step;
  const [sign, tone] = HOWS[how] ?? (["dot", "quiet"] as const);
  const text =
    how === "elsewhere" && answer !== null
      ? words.question.elsewhere(
          words.statuses[answer.status] ?? answer.status,
          words.surfaces[answer.surface ?? ""] ?? words.elsewhere,
        )
      : how === "elsewhere"
        ? words.question.gone
        : words.question[how];
  return (
    <div className="rounded-md border border-strong bg-surface p-4">
      <p ref={line} tabIndex={-1} className="font-medium">
        <State sign={sign} tone={tone}>
          {text}
        </State>
      </p>
      <p className="mt-1 line-clamp-3 font-mono text-sm text-secondary">
        {exposed(question.summary)}
      </p>
    </div>
  );
}

type Values = Readonly<Record<string, unknown>>;

/** The whole command, not only the beginning that the summary has. */
function commandOf({ payload }: Question): string | null {
  const command = ((payload.request ?? {}) as Values).command as
    | { argv?: readonly string[]; shell?: string }
    | undefined;
  if (command === undefined) return null;
  if (command.shell !== undefined) return command.shell;
  // With quotes, so that a space inside of a word is not read as the end of it.
  return (command.argv ?? [])
    .map((word) => (/^[\p{L}\p{N}_./:=@%+,-]+$/u.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}

/** What the person has opened for commands. The yes is for a command with exactly this. */
function openedOf({ payload }: Question): string[] {
  const { tools, path } = (payload.sandbox ?? {}) as Values;
  return [
    ...new Set([tools, path].flatMap((list) => (Array.isArray(list) ? list.map(String) : []))),
  ];
}

function scopeText({ payload }: Question, words: Words): string {
  const scope = payload.editable_scope;
  if (!Array.isArray(scope) || scope.length === 0) return words.question.nothing;
  return scope
    .map((one) => (one === "." ? words.question.wholeProject : exposedName(String(one))))
    .join(", ");
}

const exactOf = ({
  approval_id,
  payload_sha256,
  policy_version,
  base_revision,
  payload,
}: Question) => ({
  approval_id,
  payload_sha256,
  policy_version,
  base_revision,
  payload,
});
