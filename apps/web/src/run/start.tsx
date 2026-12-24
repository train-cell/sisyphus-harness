/** The first page: begin a run in the project of this server, open one, and see who waits for an answer. */
import { type Begun, RUN_MODES, type RunMode } from "@harness/bff/wire";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { go, isRunId, runPath } from "./address.ts";
import { change, isSignedOut, isUncertain, LONG_MS, newCommand, Unreachable } from "./api.ts";
import { useOpenApprovals, useOver, useSigned } from "./data.ts";
import { useFormat } from "./format.ts";
import { NAME } from "./name.ts";
import { Button, CommandLine, Notice, State, Wrong } from "./parts.tsx";
import { folderOf } from "./record.ts";
import { exposed, exposedName, plain } from "./text.ts";
import { useWords } from "./words/index.ts";

export function Start() {
  const words = useWords();
  useEffect(() => {
    document.title = `${words.start.title} · ${NAME}`;
  }, [words]);
  return (
    <main
      id="content"
      tabIndex={-1}
      className="mx-auto grid max-w-6xl gap-x-10 gap-y-8 p-4 sm:p-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
    >
      <Begin />
      <div className="space-y-8">
        <Waiting />
        <OpenRun />
      </div>
    </main>
  );
}

function Begin() {
  const words = useWords();
  const session = useSigned();
  const { project } = session;
  const [goal, setGoal] = useState("");
  const [mode, setMode] = useState<RunMode>("ask");
  const [isBusy, setBusy] = useState(false);
  const [isEmpty, setEmpty] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  /** The same wish has the same number, so a second try after a lost answer begins no second run. */
  const command = useRef({ wish: "", id: "" });
  useOver(error);

  const begin = async (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    if (goal.trim() === "") {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    const wish = `${mode} ${goal}`;
    if (command.current.wish !== wish) command.current = { wish, id: newCommand() };
    setBusy(true);
    setError(null);
    try {
      const body = { command_id: command.current.id, goal, mode };
      const { run_id } = await change<Begun>("POST", "/runs", body, { within: LONG_MS });
      go(runPath(run_id));
    } catch (why) {
      setBusy(false);
      setError(why);
      if (!isUncertain(why)) command.current = { wish: "", id: "" };
    }
  };

  return (
    <section aria-labelledby="begin" className="space-y-5">
      <h1 id="begin" className="text-2xl font-semibold tracking-tight">
        {words.start.title}
      </h1>
      {project === null ? (
        <p className="max-w-prose text-secondary">{words.start.noProject}</p>
      ) : (
        <form noValidate onSubmit={(event) => void begin(event)} className="space-y-5">
          <p>
            <span className="text-muted">{words.start.where}: </span>
            <strong className="font-semibold">{plain(project.name)}</strong>
            <span className="text-secondary">
              {" · "}
              {project.branch === null
                ? words.start.noBranch
                : `${words.start.branch} ${plain(project.branch)}`}
            </span>
          </p>
          <div className="space-y-1.5">
            <label htmlFor="goal" className="block font-medium">
              {words.start.goal}
            </label>
            <textarea
              ref={field}
              id="goal"
              rows={6}
              value={goal}
              onChange={(event) => {
                setGoal(event.target.value);
                setEmpty(false);
              }}
              aria-invalid={isEmpty}
              aria-describedby="goal-hint goal-problem"
              className="block w-full rounded-md border border-control bg-surface p-3"
            />
            <p id="goal-hint" className="text-sm text-muted">
              {words.start.goalHint}
            </p>
            <p id="goal-problem" role="alert" className="text-fail">
              {isEmpty ? words.start.noGoal : ""}
            </p>
          </div>
          <fieldset>
            <legend className="mb-2 font-medium">{words.start.mode}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {RUN_MODES.map((one) => {
                const [name, about] = words.modes[one];
                return (
                  <label
                    key={one}
                    className="flex gap-3 rounded-md border border-strong bg-surface p-3 hover:border-control has-checked:border-amber has-checked:bg-amber-soft"
                  >
                    <input
                      type="radio"
                      name="mode"
                      value={one}
                      checked={mode === one}
                      onChange={() => setMode(one)}
                      className="mt-1 size-4 shrink-0 accent-amber"
                    />
                    <span>
                      <span className="block font-medium">{name}</span>
                      <span className="block text-sm text-secondary">{about}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <Button type="submit" look="main" isBusy={isBusy}>
            {isBusy ? words.start.beginning : words.start.begin}
          </Button>
          {error instanceof Unreachable ? (
            <Notice role="alert" tone="warn" sign="ask" title={words.start.uncertain}>
              <p>{words.start.onceMore}</p>
            </Notice>
          ) : (
            error !== null && !isSignedOut(error) && <Wrong error={error} />
          )}
        </form>
      )}
    </section>
  );
}

function Waiting() {
  const words = useWords();
  const format = useFormat();
  const { command } = useSigned();
  const { data, error, refetch } = useOpenApprovals();
  return (
    <section aria-labelledby="waiting" className="space-y-3">
      <h2 id="waiting" className="text-lg font-semibold">
        {words.start.questions}
      </h2>
      {data === undefined && error === null && <p>{words.loading}</p>}
      {error !== null && !isSignedOut(error) && (
        <Wrong error={error} onAgain={() => void refetch()} />
      )}
      {data !== undefined && <Trouble {...data} />}
      {data?.questions.length === 0 && data.fault === null && (
        <p className="text-secondary">{words.start.noQuestions}</p>
      )}
      <ul className="space-y-3">
        {data?.questions.map(
          ({ approval_id, run_id, summary, payload, target, short_code, expires_at_utc }) => (
            <li
              key={approval_id}
              className="space-y-2 rounded-md border border-warn bg-surface p-4"
            >
              <p className="font-medium">
                <State sign="ask" tone="warn">
                  <span className="line-clamp-3 text-primary">{exposed(summary)}</span>
                </State>
              </p>
              <p className="text-sm text-secondary">
                {exposedName(folderOf({ payload, target }))}
                <br />
                {words.question.expires} {format.time(expires_at_utc)}
              </p>
              {run_id === undefined ? (
                <div className="text-sm text-secondary">
                  {words.start.inTerminal}{" "}
                  <CommandLine>{`${command} approve ${short_code}`}</CommandLine>
                </div>
              ) : (
                <RunLink runId={run_id}>{words.start.look}</RunLink>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/** Questions that nobody can answer: the record of them was changed, or cannot be read. */
export function Trouble({
  tampered,
  fault,
  hasHidden = false,
}: {
  tampered: readonly string[];
  fault: string | null;
  hasHidden?: boolean;
}) {
  const words = useWords();
  const { command } = useSigned();
  if (tampered.length === 0 && fault === null && !hasHidden) return null;
  return (
    <Notice
      role="alert"
      tone="bad"
      sign="warn"
      title={
        fault !== null
          ? `${words.question.fault} (${fault})`
          : hasHidden
            ? words.question.tamperedHere
            : words.question.tampered(tampered.length)
      }
    >
      <p>{words.question.tamperedNext}</p>
      <CommandLine>{`${command} doctor`}</CommandLine>
    </Notice>
  );
}

function RunLink({ runId, children }: { runId: string; children: string }) {
  return (
    <a
      href={runPath(runId)}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        go(runPath(runId));
      }}
      className="inline-flex min-h-11 items-center rounded-md border border-amber bg-amber px-4 py-2 font-semibold text-on-amber hover:bg-amber-hover"
    >
      {children}
    </a>
  );
}

function OpenRun() {
  const words = useWords();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [isWrong, setWrong] = useState(false);
  return (
    <form
      noValidate
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        const wanted = typed.trim();
        if (isRunId(wanted)) go(runPath(wanted));
        else setWrong(true);
      }}
      className="space-y-3"
    >
      <h2 id={`${id}-title`} className="text-lg font-semibold">
        {words.start.openTitle}
      </h2>
      <div className="space-y-1.5">
        <label htmlFor={id} className="block font-medium">
          {words.start.run}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={id}
            type="text"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setWrong(false);
            }}
            spellCheck={false}
            autoComplete="off"
            maxLength={128}
            aria-invalid={isWrong}
            aria-describedby={`${id}-hint ${id}-problem`}
            className="min-h-11 min-w-0 flex-1 basis-48 rounded-md border border-control bg-surface px-3 font-mono"
          />
          <Button type="submit">{words.start.open}</Button>
        </div>
        <p id={`${id}-hint`} className="text-sm text-muted">
          {words.start.runHint}
        </p>
        <p id={`${id}-problem`} role="alert" className="text-fail">
          {isWrong ? words.start.noRun : ""}
        </p>
      </div>
    </form>
  );
}
