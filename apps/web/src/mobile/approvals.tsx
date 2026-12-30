/**
 * The questions that wait for the person. A question is opened to be read first, by its button or by a swipe, and a swipe does nothing else.
 * Its buttons come up only when everything that a yes covers can be read on this phone. A decision needs a second press that names what it
 * does, and the question is read again before the answer goes out, so an answer is never given to a question that changed. The answer is
 * sent once: while it is on its way no button works, and without a line there is none.
 */
import type { Decided, Question, QuestionList } from "@harness/bff/wire";
import { type ReactNode, type TouchEvent, useEffect, useId, useRef, useState } from "react";
import { commandOf, exactOf, folderOf, scopeOf } from "../run/record.ts";
import { exposed, exposedName } from "../ui/text.ts";
import { call, didNothing, newCommand, PhoneFailed, Unreachable } from "./api.ts";
import { ChangeFacts, useChangeCard } from "./change.tsx";
import { askedIn, type Ctx, timeIn, useLive } from "./context.ts";
import { FilesFacts, useFilesCard } from "./files.tsx";
import { Icon, State } from "./icons.tsx";
import { usePolled, whyNotRead } from "./poll.ts";

/** Past this size the details are not shown here: a part of them could be hidden, and nobody decides by what they cannot see. */
const SHOWN_MAX = 4000;
const LOOK_EVERY_MS = 4_000;
/** A finger that goes so far to the side, and hardly up or down, has swiped. */
const SWIPE_PX = 60;
const STRAIGHT_PX = 40;

type Decision = "approve" | "deny";
type Notice =
  | "answerSent"
  | "answerUnknown"
  | "answerChanged"
  | "answerRefused"
  | "answerNotSent"
  | "codeWrong";

interface Confirm {
  readonly id: string;
  readonly decision: Decision;
  /** Made once for this one press, so a sent answer cannot be sent again as a new one. */
  readonly command: string;
  /** The revision and the digest of the question as it was shown at the first press. The answer is about these, and no other. */
  readonly revision: number;
  readonly digest: string;
}

const isSame = (question: Question | undefined, sure: Confirm): question is Question =>
  question !== undefined &&
  question.status === "pending" &&
  question.decision_revision === sure.revision &&
  question.payload_sha256 === sure.digest;

export function Approvals({ children }: { readonly children: ReactNode }) {
  const { words, withdrawn, link } = useLive();
  const polled = usePolled<QuestionList>("/approvals", LOOK_EVERY_MS);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [sending, setSending] = useState(false);
  // A press counts at once. A second press before the screen is drawn again must not send the answer a second time.
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const told = useRef<HTMLDivElement | null>(null);

  const { data, failure } = polled;
  const questions = data?.questions ?? [];
  const phone = data?.phone ?? null;
  const current = questions.find((one) => one.approval_id === open) ?? null;
  /** How many wait that one answer of the model has brought. Here each is answered by itself, because each has to be read whole (D291). */
  const besideOf = ({ together }: Question): number =>
    together === null ? 1 : questions.filter((one) => one.together === together).length;
  // Nothing is answered without a line, and nothing is kept to be sent later.
  const hasLine = failure === undefined && link === "online";

  // A question that changes while the person is asked to confirm takes the confirmation away, and the page says why.
  useEffect(() => {
    if (confirm === null || data === undefined || inFlight.current) return;
    if (
      isSame(
        data.questions.find((one) => one.approval_id === confirm.id),
        confirm,
      )
    )
      return;
    setConfirm(null);
    setNotice("answerChanged");
  }, [data, confirm]);

  // A question that is still open can be longer than the screen, and its buttons stand at its end. So the person is brought to the words that
  // say why nothing was answered. After an answer the list has the focus, and the words stand under its heading.
  useEffect(() => {
    if (notice === null || open === null) return;
    told.current?.focus({ preventScroll: true });
    told.current?.scrollIntoView({ block: "center" });
  }, [notice, open]);

  const close = (): void => {
    setConfirm(null);
    setOpen(null);
    // The question is gone from the screen, so the focus goes to the list and not to nowhere.
    heading.current?.focus();
  };
  const show = (id: string): void => {
    setConfirm(null);
    setNotice(null);
    setOpen(id);
  };

  async function decide(sure: Confirm, code: string | null) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    // Until the answer itself is on its way, a line that breaks means that nothing was sent.
    let hasLeft = false;
    try {
      // The question is read again first: what was shown must still be what is asked.
      const fresh = await call<QuestionList>("GET", "/approvals");
      if (
        !isSame(
          fresh.questions.find((one) => one.approval_id === sure.id),
          sure,
        )
      ) {
        setNotice("answerChanged");
        close();
        return;
      }
      hasLeft = true;
      await call<Decided>("POST", `/approvals/${encodeURIComponent(sure.id)}/${sure.decision}`, {
        command_id: sure.command,
        expected_revision: sure.revision,
        payload_sha256: sure.digest,
        ...(code === null ? {} : { short_code: code }),
      });
      setNotice("answerSent");
      close();
    } catch (error) {
      if (error instanceof PhoneFailed && error.status === 401) {
        withdrawn("signedOut");
        return;
      }
      if (!hasLeft) setNotice("answerNotSent");
      else if (error instanceof Unreachable) setNotice("answerUnknown");
      else if (error instanceof PhoneFailed && error.status === 409) setNotice("answerChanged");
      else if (error instanceof PhoneFailed && error.code === "ERR_DENIED" && code !== null)
        setNotice("codeWrong");
      else if (didNothing(error)) setNotice("answerRefused");
      else setNotice("answerUnknown");
    } finally {
      inFlight.current = false;
      setSending(false);
      setConfirm(null);
      polled.reload();
    }
  }

  return (
    <>
      {/* An open question has the screen for itself: what stands above it would only push its buttons away from the thumb. */}
      {current === null ? children : null}
      <section className="stack" aria-labelledby="approvals-title">
        <h2 id="approvals-title" ref={heading} tabIndex={-1}>
          {words.approvalsTitle}
        </h2>
        {/* It is there before its words are, or a screen reader does not say them. */}
        <div role="status" className="told" ref={told} tabIndex={-1}>
          {notice !== null ? (
            <State sign={notice === "answerSent" ? "ok" : "warn"}>
              {notice === "codeWrong" ? words.change.codeWrong : words[notice]}
            </State>
          ) : null}
        </div>
        {data !== undefined && data.tampered.length > 0 ? (
          <State sign="warn" role="alert">
            {words.approvalsTampered}
          </State>
        ) : null}
        {data !== undefined && data.fault !== null ? (
          <State sign="fail" role="alert">
            {words.approvalsFault}
          </State>
        ) : null}
        {data === undefined && failure === undefined ? (
          <State sign="wait" role="status">
            {words.statusLoading}
          </State>
        ) : null}
        {failure !== undefined ? (
          <State sign="warn" role="alert">
            {whyNotRead(failure, words)}
          </State>
        ) : null}
        {phone !== null && !phone.acts ? (
          <State sign="off">{words.readerApprovals(phone.at_computer)}</State>
        ) : null}
        {phone?.acts === true && questions.length === 0 ? (
          <p className="note">{words.approvalsEmpty}</p>
        ) : null}

        {current === null ? (
          <>
            {questions.map((one) => (
              <Card
                key={one.approval_id}
                question={one}
                beside={besideOf(one)}
                onOpen={() => show(one.approval_id)}
              />
            ))}
            {phone?.acts === true && phone.at_computer > 0 ? (
              <p className="note">{words.moreAtComputer(phone.at_computer)}</p>
            ) : null}
          </>
        ) : (
          <Detail
            key={current.approval_id}
            question={current}
            beside={besideOf(current)}
            hasSecret={phone?.hidden.includes(current.approval_id) !== false}
            isJob={phone?.jobs.includes(current.approval_id) !== false}
            hasLine={hasLine}
            isBusy={sending}
            confirm={confirm?.id === current.approval_id ? confirm : null}
            onBack={close}
            onAsk={(decision) => {
              setNotice(null);
              setConfirm({
                id: current.approval_id,
                decision,
                command: newCommand(),
                revision: current.decision_revision,
                digest: current.payload_sha256,
              });
            }}
            onCancel={() => setConfirm(null)}
            onSure={(code) => {
              if (confirm !== null) void decide(confirm, code);
            }}
          />
        )}
      </section>
    </>
  );
}

/** One question in the list. A swipe to the side opens it, as its button does; neither of them answers anything. */
function Card({
  question,
  beside,
  onOpen,
}: {
  readonly question: Question;
  readonly beside: number;
  readonly onOpen: () => void;
}) {
  const { words, language } = useLive();
  const start = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const id = useId();
  const placeOf = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    return touch === undefined ? null : { x: touch.clientX, y: touch.clientY };
  };
  return (
    <div
      className="card"
      onTouchStart={(event) => {
        start.current = event.touches.length === 1 ? placeOf(event) : null;
      }}
      onTouchEnd={(event) => {
        const [from, to] = [start.current, placeOf(event)];
        start.current = null;
        if (from === null || to === null) return;
        if (Math.abs(to.x - from.x) >= SWIPE_PX && Math.abs(to.y - from.y) <= STRAIGHT_PX) onOpen();
      }}
      onTouchCancel={() => {
        start.current = null;
      }}
    >
      <p id={id}>{titleOf(question, { words, language })}</p>
      <p className="help">{kindOf(question, words)}</p>
      {beside > 1 ? <p className="note">{words.cameTogether(beside)}</p> : null}
      <button type="button" onClick={onOpen} aria-describedby={id}>
        {words.openDetails}
        <Icon sign="open" />
      </button>
    </div>
  );
}

/** The job of a question about one: its whole text, and what it may change. Its summary has only the beginning of the text. */
function jobOf({ scopes, payload }: Question) {
  if (scopes[0] !== "cron_proposal") return null;
  const does = (payload.does ?? {}) as Readonly<Record<string, unknown>>;
  return {
    text: String(does.goal ?? does.text ?? ""),
    mayChange: Array.isArray(does.editable_scope) ? does.editable_scope.map(String) : [],
  };
}

type Words = ReturnType<typeof useLive>["words"];

/** Of a change of files the names, in the language of the page. The kernel says the rest in English. */
const titleOf = (
  { files, summary }: Question,
  { words, language }: Pick<Ctx, "words" | "language">,
): string =>
  files === undefined
    ? exposed(askedIn(language, summary))
    : `${words.files.title}: ${files.map(exposedName).join(", ")}`;

const kindOf = ({ kind, change_id, files, scopes }: Question, words: Words): string => {
  if (change_id !== null) return words.change.kind;
  if (files !== undefined) return words.files.kind;
  if (scopes[0] === "fs_read") return words.files.read;
  return scopes[0] === "cron_proposal" ? words.job.kind : words.kinds[kind];
};

function Detail({
  question,
  beside,
  hasSecret,
  isJob,
  hasLine,
  isBusy,
  confirm,
  onBack,
  onAsk,
  onCancel,
  onSure,
}: {
  readonly question: Question;
  readonly beside: number;
  readonly hasSecret: boolean;
  /** A job that works: the phone may refuse it, and the yes is given at the computer. */
  readonly isJob: boolean;
  readonly hasLine: boolean;
  readonly isBusy: boolean;
  readonly confirm: Confirm | null;
  readonly onBack: () => void;
  readonly onAsk: (decision: Decision) => void;
  readonly onCancel: () => void;
  readonly onSure: (code: string | null) => void;
}) {
  const { words, language } = useLive();
  const heading = useRef<HTMLHeadingElement | null>(null);
  const change = useChangeCard(question);
  const found = useFilesCard(question);
  const isForFiles = question.files !== undefined;
  // The details take the place of the list, so whoever listens to the page begins at their first line.
  useEffect(() => heading.current?.focus(), []);
  const [approve, deny] = [
    useRef<HTMLButtonElement | null>(null),
    useRef<HTMLButtonElement | null>(null),
  ];
  const asked = useRef<Decision | null>(null);
  // Whoever takes the first press back stands at the button of that press again, and not at the beginning of the page.
  useEffect(() => {
    const before = asked.current;
    asked.current = confirm?.decision ?? null;
    if (confirm !== null || before === null) return;
    const button = (before === "approve" ? approve : deny).current;
    (button?.disabled === false ? button : heading.current)?.focus();
  }, [confirm, approve, deny]);

  const command = commandOf(question);
  const exact = JSON.stringify(exactOf(question), null, 2);
  const why = hasSecret
    ? words.detailsHidden
    : exact.length > SHOWN_MAX
      ? words.detailsTooLong
      : null;
  // Of a change every line has to be there for a yes. A no is good without them: it lets nothing in.
  const mayDeny = why === null || question.change_id !== null || isForFiles;
  const isAllThere = isForFiles
    ? found.card?.is_whole === true
    : question.change_id === null || change.card?.lines != null;
  const mayApprove = why === null && !isJob && isAllThere;
  const named = (one: string) => (one === "." ? words.wholeProject : exposedName(one));
  /** A right is a name, and the one of a job also says where: `fs_read: src, docs`. */
  const rightOf = (scope: string): string => {
    const [name = "", places] = scope.split(": ", 2);
    const right = words.scopes[name];
    if (right === undefined) return exposedName(scope);
    return places ? `${right} (${places.split(", ").map(named).join(", ")})` : right;
  };
  const scopes = question.scopes.map(rightOf).join(", ");
  const job = jobOf(question);
  const changes = (job?.mayChange ?? scopeOf(question)).map(named).join(", ");

  return (
    <section className="card" aria-labelledby="detail-title">
      <button type="button" onClick={onBack}>
        {words.backToList}
      </button>
      <h3 id="detail-title" ref={heading} tabIndex={-1}>
        {titleOf(question, { words, language })}
      </h3>
      <dl>
        <dt>{words.kindLabel}</dt>
        <dd>{kindOf(question, words)}</dd>
        {question.change_id === null ? (
          <>
            <dt>{words.folderLabel}</dt>
            <dd>{exposedName(folderOf(question))}</dd>
            {/* Of a command nobody knows which files it changes. The other questions name theirs. */}
            {isForFiles || question.scopes[0] === "fs_read" ? null : (
              <>
                <dt>{words.mayChangeLabel}</dt>
                <dd>{changes === "" ? words.nothing : changes}</dd>
              </>
            )}
          </>
        ) : null}
        <dt>{words.scopeLabel}</dt>
        <dd>{scopes}</dd>
        {question.network === undefined ? null : (
          <>
            <dt>{words.networkLabel}</dt>
            <dd>{words.noNetwork[question.network]}</dd>
          </>
        )}
        <dt>{words.expiresLabel}</dt>
        <dd>
          <time dateTime={question.expires_at_utc}>
            {timeIn(language, question.expires_at_utc)}
          </time>
        </dd>
        <dt>{words.codeLabel}</dt>
        <dd className="code">{question.short_code}</dd>
      </dl>
      {beside > 1 ? <p className="note">{words.cameTogether(beside)}</p> : null}
      {why !== null ? (
        <State sign="warn">{why}</State>
      ) : (
        <>
          {command === null ? null : (
            <>
              <h4>{words.commandLabel}</h4>
              <pre className="details command">{exposed(command)}</pre>
            </>
          )}
          {job === null ? null : (
            <>
              <h4>{words.job.textLabel}</h4>
              <pre className="details job">{exposed(job.text)}</pre>
            </>
          )}
          {question.change_id === null ? null : <ChangeFacts change={change} />}
          {isForFiles ? <FilesFacts found={found} /> : null}
          <details>
            <summary>
              <Icon sign="open" />
              {words.detailsExact}
            </summary>
            <pre className="details exact">{exposed(exact)}</pre>
          </details>
        </>
      )}

      {isJob && why === null ? <State sign="warn">{words.jobAtComputer}</State> : null}
      {confirm === null && (mayApprove || mayDeny) ? (
        <>
          <div className="row">
            {mayApprove ? (
              <button
                type="button"
                ref={approve}
                className="primary"
                disabled={isBusy || !hasLine}
                onClick={() => onAsk("approve")}
              >
                {words.approve}
              </button>
            ) : null}
            {mayDeny ? (
              <button
                type="button"
                ref={deny}
                disabled={isBusy || !hasLine}
                onClick={() => onAsk("deny")}
              >
                {words.deny}
              </button>
            ) : null}
          </div>
          {hasLine ? null : <State sign="wait">{words.answerWaits}</State>}
        </>
      ) : null}
      {confirm !== null ? (
        <Sure
          question={question}
          decision={confirm.decision}
          isBusy={isBusy}
          hasLine={hasLine}
          onCancel={onCancel}
          onSure={onSure}
        />
      ) : null}
    </section>
  );
}

/** The second press. It names what the answer does, and a yes to a change of the harness also wants the code of its question (D67). */
function Sure({
  question,
  decision,
  isBusy,
  hasLine,
  onCancel,
  onSure,
}: {
  readonly question: Question;
  readonly decision: Decision;
  readonly isBusy: boolean;
  readonly hasLine: boolean;
  readonly onCancel: () => void;
  readonly onSure: (code: string | null) => void;
}) {
  const { words, language } = useLive();
  const [code, setCode] = useState("");
  const box = useRef<HTMLFieldSetElement | null>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    // The buttons stand at its end, so the end is what has to be seen.
    box.current?.scrollIntoView({ block: "end" });
  }, []);
  const isYes = decision === "approve";
  const { files } = question;
  const own =
    question.change_id !== null
      ? words.change
      : files !== undefined
        ? words.files
        : jobOf(question) && words.job;
  const say = own ?? words;
  const needsCode = isYes && question.change_id !== null;
  const what =
    question.change_id !== null
      ? question.target
      : (files?.join("\n") ?? commandOf(question) ?? askedIn(language, question.summary));
  return (
    <fieldset
      className="card"
      ref={box}
      tabIndex={-1}
      aria-describedby={isYes ? "sure-text sure-what" : "sure-text"}
    >
      <legend className="help">{isYes ? words.approve : words.deny}</legend>
      <p id="sure-text">{isYes ? say.confirmApprove : say.confirmDeny}</p>
      {isYes ? (
        <div id="sure-what" className="stack">
          <p className="note">{own?.consequence ?? words.consequence[question.kind]}</p>
          <pre className="details">{exposed(what)}</pre>
        </div>
      ) : null}
      {needsCode ? (
        <div className="field">
          <label htmlFor="sure-code">{words.change.typeCode}</label>
          <input
            id="sure-code"
            value={code}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={20}
            aria-describedby="sure-code-help"
            onChange={(event) => setCode(event.target.value)}
          />
          <p className="help" id="sure-code-help">
            {words.change.codeHelp(question.short_code)}
          </p>
        </div>
      ) : null}
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={isBusy || !hasLine || (needsCode && code.trim() === "")}
          onClick={() => onSure(needsCode ? code.trim() : null)}
        >
          {isBusy ? words.sending : isYes ? words.confirmYes : words.confirmNo}
        </button>
        <button type="button" disabled={isBusy} onClick={onCancel}>
          {words.cancel}
        </button>
      </div>
      {hasLine ? null : <State sign="wait">{words.answerWaits}</State>}
    </fieldset>
  );
}
