/**
 * The questions that wait for the person. A question is opened to be read first. Its buttons come up only when the details can be shown
 * in full on this phone. A decision needs a second press that names what it does, and the question is read again before the answer goes
 * out, so an answer is never given to a question that changed. The answer is sent once: while it is on its way no button works.
 */
import type { Decided, OpenApprovals, Question } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { exposed } from "../ui/text.ts";
import { call, newCommand, PhoneFailed, Unreachable } from "./api.ts";
import { useLive } from "./context.ts";
import { usePolled } from "./poll.ts";

/** Past this size the details are not shown here: a part of them could be hidden, and nobody decides by what they cannot see. */
const SHOWN_MAX = 4000;
const LOOK_EVERY_MS = 4_000;

type Decision = "approve" | "deny";

interface Confirm {
  readonly id: string;
  readonly decision: Decision;
  /** Made once for this one press, so a sent answer cannot be sent again as a new one. */
  readonly command: string;
  /** The revision and the digest of the question as it was shown at the first press. The answer is about these, and no other. */
  readonly revision: number;
  readonly digest: string;
}

export function Approvals() {
  const { words, language, withdrawn } = useLive();
  const polled = usePolled<OpenApprovals>("/approvals", LOOK_EVERY_MS);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [sending, setSending] = useState(false);
  // A press counts at once. A second press before the screen is drawn again must not send the answer a second time.
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

  const data = polled.data;
  const questions = data?.questions ?? [];
  const current = questions.find((one) => one.approval_id === open) ?? null;

  // A question that changes while the person is asked to confirm takes the confirmation away, and the page says why.
  useEffect(() => {
    if (confirm === null || data === undefined) return;
    const now = data.questions.find((one) => one.approval_id === confirm.id);
    if (
      now !== undefined &&
      now.decision_revision === confirm.revision &&
      now.payload_sha256 === confirm.digest
    )
      return;
    setConfirm(null);
    setNotice(words.answerChanged);
  }, [data, confirm, words.answerChanged]);

  async function decide(sure: Confirm) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    try {
      // The question is read again first: what was shown must still be what is asked.
      const fresh = await call<OpenApprovals>("GET", "/approvals");
      const now = fresh.questions.find((one) => one.approval_id === sure.id);
      if (
        now === undefined ||
        now.status !== "pending" ||
        now.decision_revision !== sure.revision ||
        now.payload_sha256 !== sure.digest
      ) {
        setNotice(words.answerChanged);
        setConfirm(null);
        setOpen(null);
        polled.reload();
        return;
      }
      await call<Decided>("POST", `/approvals/${encodeURIComponent(sure.id)}/${sure.decision}`, {
        command_id: sure.command,
        expected_revision: sure.revision,
        payload_sha256: sure.digest,
      });
      setNotice(words.answerSent);
      setOpen(null);
    } catch (failure) {
      if (failure instanceof Unreachable) setNotice(words.answerUnknown);
      else if (failure instanceof PhoneFailed && failure.status === 401) {
        withdrawn("signedOut");
        return;
      } else if (failure instanceof PhoneFailed && failure.status === 409)
        setNotice(words.answerChanged);
      else if (failure instanceof PhoneFailed && failure.retry !== "after_reconcile")
        // The server answered and said no: nothing was changed.
        setNotice(words.answerRefused);
      else setNotice(words.answerUnknown);
    } finally {
      inFlight.current = false;
      setSending(false);
      setConfirm(null);
      polled.reload();
    }
  }

  return (
    <section className="body" aria-labelledby="approvals-title" style={{ padding: 0 }}>
      <h2 id="approvals-title">{words.approvalsTitle}</h2>
      {notice !== null ? (
        <p className="note" role="status">
          {notice}
        </p>
      ) : null}
      {data !== undefined && data.tampered.length > 0 ? (
        <p className="warn" role="alert">
          {words.approvalsTampered}
        </p>
      ) : null}
      {data !== undefined && data.fault !== null ? (
        <p className="fail" role="alert">
          {words.approvalsFault}
        </p>
      ) : null}
      {data === undefined && polled.failure === undefined ? (
        <p className="note" role="status">
          {words.checking}
        </p>
      ) : null}
      {polled.failure !== undefined ? (
        <p className="warn" role="alert">
          {words.unreachable}
        </p>
      ) : null}
      {data !== undefined && questions.length === 0 ? (
        <p className="note">{words.approvalsEmpty}</p>
      ) : null}

      {current === null
        ? questions.map((one) => (
            <div className="card" key={one.approval_id}>
              <p>{exposed(one.summary)}</p>
              <p className="help">{words.kinds[one.kind]}</p>
              <div>
                <button
                  type="button"
                  aria-expanded={false}
                  onClick={() => {
                    setConfirm(null);
                    setOpen(one.approval_id);
                  }}
                >
                  {words.openDetails}
                </button>
              </div>
            </div>
          ))
        : null}

      {current !== null ? (
        <Detail
          question={current}
          language={language}
          busy={sending}
          confirm={confirm}
          onBack={() => {
            setConfirm(null);
            setOpen(null);
          }}
          onAsk={(decision) => {
            setConfirm({
              id: current.approval_id,
              decision,
              command: newCommand(),
              revision: current.decision_revision,
              digest: current.payload_sha256,
            });
          }}
          onCancel={() => setConfirm(null)}
          onSure={() => {
            if (confirm !== null) void decide(confirm);
          }}
        />
      ) : null}
    </section>
  );
}

function Detail({
  question,
  language,
  busy,
  confirm,
  onBack,
  onAsk,
  onCancel,
  onSure,
}: {
  readonly question: Question;
  readonly language: "en" | "el";
  readonly busy: boolean;
  readonly confirm: Confirm | null;
  readonly onBack: () => void;
  readonly onAsk: (decision: Decision) => void;
  readonly onCancel: () => void;
  readonly onSure: () => void;
}) {
  const { words } = useLive();
  const details = JSON.stringify(question.payload, null, 2) ?? "";
  const canShow = details.length <= SHOWN_MAX;
  const asking = confirm !== null && confirm.id === question.approval_id ? confirm : null;

  return (
    <section className="card" aria-labelledby="detail-title">
      <button type="button" onClick={onBack}>
        {words.backToList}
      </button>
      <h3 id="detail-title">{exposed(question.summary)}</h3>
      <dl className="field" style={{ margin: 0 }}>
        <dt>{words.kindLabel}</dt>
        <dd style={{ margin: 0 }}>{words.kinds[question.kind]}</dd>
        <dt>{words.targetLabel}</dt>
        <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{exposed(question.target)}</dd>
        <dt>{words.scopeLabel}</dt>
        <dd style={{ margin: 0 }}>{exposed(question.scopes.join(", "))}</dd>
        <dt>{words.expiresLabel}</dt>
        <dd style={{ margin: 0 }}>
          <time dateTime={question.expires_at_utc}>
            {new Date(question.expires_at_utc).toLocaleString(
              language === "el" ? "el-GR" : "en-GB",
            )}
          </time>
        </dd>
      </dl>
      <h4>{words.detailsLabel}</h4>
      {canShow ? (
        <pre className="details">{exposed(details)}</pre>
      ) : (
        <p className="warn" role="note">
          {words.detailsTooLong}
        </p>
      )}

      {canShow && asking === null ? (
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => onAsk("approve")}
          >
            {words.approve}
          </button>
          <button type="button" disabled={busy} onClick={() => onAsk("deny")}>
            {words.deny}
          </button>
        </div>
      ) : null}

      {asking !== null ? (
        <fieldset className="card">
          <legend className="help">
            {asking.decision === "approve" ? words.approve : words.deny}
          </legend>
          <p>{asking.decision === "approve" ? words.confirmApprove : words.confirmDeny}</p>
          <div className="row">
            <button type="button" className="primary" disabled={busy} onClick={onSure}>
              {busy
                ? words.sending
                : asking.decision === "approve"
                  ? words.confirmYes
                  : words.confirmNo}
            </button>
            <button type="button" disabled={busy} onClick={onCancel}>
              {words.cancel}
            </button>
          </div>
        </fieldset>
      ) : null}
    </section>
  );
}
