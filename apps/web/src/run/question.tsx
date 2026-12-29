/** One question and its answer. Everything that a yes covers stands here before the buttons (plan H13 "Review flow"). */
import type { Question, Run } from "@harness/bff/wire";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormat } from "../ui/format.ts";
import { useNow } from "../ui/hooks.ts";
import { Icon, type Sign } from "../ui/icons.tsx";
import { Box, Button, Fact, Facts, Notice, State, type Tone, Wrong } from "../ui/parts.tsx";
import { exposed, exposedName } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { Always } from "./always.tsx";
import { Answers, type Quiet, useQuiet } from "./answers.tsx";
import { AskedFiles, useAskedFiles } from "./asked-files.tsx";
import { type Card, type Deciding, groupsOf, type Step } from "./decide.ts";
import { yoursOf } from "./proof.ts";
import { commandOf, exactOf, folderOf, openedOf, scopeOf } from "./record.ts";
import type { Checked } from "./timeline.ts";

interface QuestionsProps {
  readonly run: Run;
  readonly deciding: Deciding;
  readonly checks: readonly Checked[];
  /** How many files are different, or null while nobody knows. */
  readonly files: number | null;
  /** The clock of the server at the last look. */
  readonly now: string;
  readonly onSeeChanges: () => void;
  /** The kinds of commands that the person can allow for good, in words, by the IDs of the questions. */
  readonly always: Readonly<Record<string, string>>;
}

/** Several runs can stand on one page, so the name of the place has the run in it. */
export const questionsOf = (runId: string): string => `questions-${runId}`;

export function Questions({
  run,
  deciding,
  checks,
  files,
  now,
  onSeeChanges,
  always,
}: QuestionsProps) {
  const words = useWords();
  const { cards } = deciding;
  // The clock of this browser can be wrong. What counts is how far it is from the one of the server.
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(Date.parse(now) - Date.now()), [now]);
  const open = cards.filter(({ step }) => step.at !== "settled");
  const settled = cards.filter(({ step }) => step.at === "settled").slice(-1);
  const quiet = useQuiet(
    open
      .map(({ question: { approval_id, decision_revision, payload_sha256 }, step }) =>
        [approval_id, decision_revision, payload_sha256, step.at].join(" "),
      )
      .join("\n"),
  );
  if (open.length === 0 && settled.length === 0) return null;
  return (
    <section aria-labelledby={questionsOf(run.run_id)} className="space-y-4">
      <h2 id={questionsOf(run.run_id)} tabIndex={-1} className="text-lg font-semibold">
        {open.length === 0 ? words.details.answers : words.question.many(open.length)}
      </h2>
      {settled.map((card) => (
        <Settled key={card.question.approval_id} card={card} />
      ))}
      {groupsOf(open).map((group) => (
        <Asked
          key={group[0].question.approval_id}
          run={run}
          group={group}
          deciding={deciding}
          quiet={quiet}
          checks={checks}
          files={files}
          offset={offset}
          onSeeChanges={onSeeChanges}
          always={always}
        />
      ))}
    </section>
  );
}

interface AskedProps extends Omit<QuestionsProps, "now"> {
  /** One question, or all that one answer is for. They differ in nothing but what they do. */
  readonly group: readonly [Card, ...Card[]];
  readonly quiet: Quiet;
  readonly offset: number;
}

function Asked(props: AskedProps) {
  const { run, group, deciding, quiet, checks, files, offset, onSeeChanges, always } = props;
  const words = useWords();
  const format = useFormat();
  const now = useNow(true) + offset;
  const [{ question }] = group;
  const questions = group.map((card) => card.question);
  const ends = questions.map((one) => one.expires_at_utc).sort()[0] ?? question.expires_at_utc;
  const left = Date.parse(ends) - now;
  const isTooOld = left <= 0;
  const id = `question-${question.approval_id}`;
  // The first one about which there is something to say says how the answer stands.
  const isSaid = ({ step }: Card) => step.at !== "open" || step.note !== null;
  const { step } = group.find(isSaid) ?? group[0];
  const isBusy =
    isTooOld || group.some(({ step: { at } }) => at === "sending" || at === "uncertain");
  const isForFiles = question.files !== undefined;
  const isRead = question.scopes[0] === "fs_read";
  const network = questions.find((one) => one.network !== undefined)?.network;
  // Nobody says yes to lines that have not come yet. A no needs none of them.
  const [read, setRead] = useState<ReadonlySet<string>>(new Set());
  const onRead = useCallback((one: string) => setRead((before) => new Set(before).add(one)), []);
  const isWaiting = isForFiles && questions.some((one) => !read.has(one.approval_id));
  const isAllowing = step.at === "sending" && step.word !== "deny";
  const [kind, ...kinds] = questions.map((one) => always[one.approval_id]);
  const isOneKind = kind !== undefined && kinds.every((other) => other === kind);
  const [isAlways, setAlways] = useState(false);
  return (
    <article
      aria-labelledby={id}
      className="space-y-4 rounded-lg border-2 border-warn bg-surface p-4 sm:p-5"
    >
      <h3 id={id} className="flex items-baseline gap-2 font-semibold">
        <Icon sign="ask" className="translate-y-[0.15em] text-warn" />
        {isForFiles
          ? words.question.files.change(questions.flatMap((one) => one.files ?? []).length)
          : isRead
            ? words.question.files.read
            : questions.length > 1
              ? words.question.commands(questions.length)
              : (words.question.kinds[question.kind] ?? words.question.otherKind)}
      </h3>
      {questions.map((one, at) => (
        <Act
          key={one.approval_id}
          question={one}
          place={questions.length === 1 ? null : [at + 1, questions.length]}
          onRead={onRead}
        />
      ))}
      <Facts>
        <Fact name={words.question.where}>
          <span className="font-mono text-sm">{exposedName(folderOf(question))}</span>
        </Fact>
        <Fact name={words.question.may}>
          {question.scopes.map((one) => words.scopes[one] ?? exposedName(one)).join(", ")}
        </Fact>
        {network !== undefined && (
          <Fact name={words.question.network}>{words.question.noNetwork[network]}</Fact>
        )}
        {openedOf(question).length > 0 && (
          <Fact name={words.question.with}>
            <span className="font-mono text-sm">
              {openedOf(question).map(exposedName).join(", ")}
            </span>
          </Fact>
        )}
        {/* Of a command nobody knows which files it changes. The other questions name theirs. */}
        {!isForFiles && !isRead && (
          <Fact name={words.question.changes}>
            {scopeOf(question)
              .map((one) => (one === "." ? words.question.wholeProject : exposedName(one)))
              .join(", ") || words.question.nothing}
          </Fact>
        )}
        {typeof question.payload.wall_ms === "number" && (
          <Fact name={words.question.longest}>{format.duration(question.payload.wall_ms)}</Fact>
        )}
        <Fact name={words.question.expires}>
          <span className={left < 60_000 ? "font-semibold text-warn" : ""}>
            {format.time(ends)} ({words.question.remaining(format.duration(Math.max(0, left)))})
          </span>
        </Fact>
        <Fact name={words.question.code}>
          <span className="font-mono">{questions.map((one) => one.short_code).join(", ")}</span>{" "}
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
            {exposed(
              JSON.stringify(
                questions.length === 1 ? exactOf(question) : questions.map(exactOf),
                null,
                2,
              ),
            )}
          </pre>
        </Box>
      </details>
      <p className="text-sm text-secondary">
        {questions.length === 1
          ? words.question.onlyThis
          : words.question.onlyThese(questions.length)}
      </p>
      <Note step={step} isTooOld={isTooOld} look={deciding.look} />
      <Answers
        id={question.approval_id}
        labelledBy={id}
        quiet={quiet}
        isBusy={isBusy || isWaiting}
        yes={
          isAllowing
            ? words.question.allowing
            : questions.length === 1
              ? words.question.allow
              : words.question.allowAll(questions.length)
        }
        onYes={() => void deciding.decideAll(questions, "approve")}
      >
        <Button
          sign="cross"
          isBusy={isBusy}
          aria-describedby={id}
          onClick={() => void deciding.decideAll(questions, "deny")}
        >
          {step.at === "sending" && step.word === "deny"
            ? words.question.denying
            : questions.length === 1
              ? words.question.deny
              : words.question.denyAll}
        </Button>
        {isOneKind && !isAlways && (
          <Button
            look="quiet"
            isBusy={isBusy}
            aria-describedby={id}
            onClick={() => setAlways(true)}
          >
            {words.question.always(exposed(kind))}
          </Button>
        )}
      </Answers>
      {isOneKind && isAlways && (
        <Always
          id={question.approval_id}
          isBusy={isBusy}
          onYes={(rule) => void deciding.decideAll(questions, "always", rule)}
          onBack={() => setAlways(false)}
        />
      )}
    </article>
  );
}

/** What one question would do, whole: its command, or the lines of its files. `onRead` hears its ID when these are there. */
function Act({
  question,
  place,
  onRead,
}: {
  readonly question: Question;
  /** Which one of how many it is, when there are several. */
  readonly place: readonly [number, number] | null;
  readonly onRead: (approvalId: string) => void;
}) {
  const words = useWords();
  const found = useAskedFiles(question);
  const { approval_id } = question;
  const isThere = found.data !== undefined;
  useEffect(() => {
    if (isThere) onRead(approval_id);
  }, [isThere, onRead, approval_id]);
  if (question.files !== undefined) return <AskedFiles found={found} />;
  const isRead = question.scopes[0] === "fs_read";
  const text = commandOf(question) ?? words.askedAbout(question.summary);
  const shown = exposed(text);
  const name = isRead ? words.question.files.name : words.question.command;
  return (
    <>
      {/* As high as its text. A box that ends before the command does would hide the rest of what the yes allows. */}
      <Box
        label={place === null ? name : words.question.nameOf(name, ...place)}
        className="rounded-md border border-strong bg-canvas"
      >
        <pre className="p-3 font-mono whitespace-pre-wrap">{shown}</pre>
      </Box>
      {shown !== text && (
        <p>
          <State sign="warn" tone="bad">
            {words.question.hidden}
          </State>
        </p>
      )}
    </>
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
}: Omit<AskedProps, "group" | "deciding" | "quiet" | "offset" | "always">) {
  const words = useWords();
  const bad = checks.filter(({ outcome }) => outcome !== "passed");
  const wanted = run.contract.acceptance_checks.length - yoursOf(run).size;
  return (
    <div className="space-y-1">
      {checks.length === 0 ? (
        <p>
          <State sign="clock" tone="quiet">
            {words.question.noChecks(wanted)}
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
  forGood: ["check", "good"],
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
        {exposed(words.askedAbout(question.summary))}
      </p>
    </div>
  );
}
