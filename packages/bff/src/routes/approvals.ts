/**
 * Questions to the person, and the answers (plan Appendix B and C). The page sends back what it has shown: the revision and the digest of
 * the question. The kernel has the last word. It looks at the record itself and takes one answer only, whichever page or terminal is first.
 */
import { type ApprovalQuestion, askedChange, askedFiles, isWorkingJob } from "@harness/protocol";
import { filesAsked, isWhole, networkAsked, togetherIn } from "@harness/tools";
import { textIn } from "../body.ts";
import { ApiError, notFound } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import type { AlwaysPort, ChangeReview, ChangeVersion } from "../ports.ts";
import { allows, type Session } from "../sessions.ts";
import {
  type ChangeCard,
  type ChangeNotShown,
  type Decided,
  type FilesCard,
  MOST_CHANGE_LETTERS,
  MOST_CHANGE_LINES,
  type OpenApprovals,
  type PhoneStanding,
  type Question,
  type QuestionList,
  type Run,
} from "../wire.ts";
import { actsNow } from "./acting.ts";
import { idIn, requireRevision } from "./runs.ts";
import { type App, answer, type Input, type Request, route, type Server } from "./web.ts";

interface Listed {
  readonly questions: readonly ApprovalQuestion[];
  readonly tampered: readonly string[];
  readonly fault: string | null;
}

export function approvalRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/approvals", async (c, session) => {
    const listed = await read(session.kernel, (kernel) => kernel.call("trust.approval_list", {}));
    const open = openQuestions(session, listed, server.now());
    const list: QuestionList = { ...open, phone: await standingOf(session, listed, open) };
    return answer(c, list);
  });
  route(app, server, "GET", "/api/v1/approvals/:id/change", async (c, session) =>
    answer(c, await cardFor(session, idIn(c))),
  );
  route(app, server, "GET", "/api/v1/approvals/:id/files", async (c, session) =>
    answer(c, await filesFor(session, idIn(c))),
  );
  route(app, server, "GET", "/api/v1/approvals/:id/always", async (c, session) => {
    const { approval, short_code, run } = await openQuestion(session, idIn(c));
    await withoutSecret(approval, short_code);
    return answer(c, await told(() => ruleOf(run).draft(approval, runOf(run))));
  });
  route(app, server, "POST", "/api/v1/approvals/:id/always", (c, session, input) =>
    decide(c, session, input, true, textIn(input.fields, "rule_sha256", 64)),
  );
  route(app, server, "POST", "/api/v1/approvals/:id/approve", (c, session, input) =>
    decide(c, session, input, true),
  );
  route(app, server, "POST", "/api/v1/approvals/:id/deny", (c, session, input) =>
    decide(c, session, input, false),
  );

  /** `rule`: the digest of the rule that the person has read. It counts from here on for all commands like this one, and the yes for this one too. */
  async function decide(
    c: Request,
    session: Session,
    input: Input,
    isYes: boolean,
    rule: string | null = null,
  ) {
    const approval_id = idIn(c);
    const command_id = input.commandId;
    const seen = {
      revision: requireRevision(input),
      digest: textIn(input.fields, "payload_sha256", 64),
    };
    const typed =
      input.fields.short_code === undefined ? null : textIn(input.fields, "short_code", 20);
    const decision = isYes ? "approved" : "denied";
    const decided = await server.commands.once(
      session,
      command_id,
      {
        ...{ act: rule === null ? decision : "always", approval_id, ...seen },
        ...(typed === null ? {} : { short_code: typed }),
        ...(rule === null ? {} : { rule_sha256: rule }),
      },
      "asks",
      async (): Promise<Decided> => {
        const { approval, short_code, run } = await openQuestion(session, approval_id);
        if (approval.decision_revision !== seen.revision || approval.payload_sha256 !== seen.digest)
          throw new ApiError(409, "ERR_STALE_BASE", "the question has changed. Look at it again");
        if (isYes && run !== null && server.ports.needsTerminal(run))
          throw new ApiError(
            403,
            "ERR_NEEDS_TERMINAL",
            `only you can say yes to a program of somebody else, at a terminal: ${server.ports.command} approve ${short_code}`,
          );
        // A job that works stays when the phone is gone, so its yes is given where the whole job is read, and the kernel takes none of a
        // device to it (D76).
        if (isYes && session.device !== null && isWorkingJob(approval))
          throw new ApiError(
            403,
            "ERR_NEEDS_TERMINAL",
            `a phone cannot show the whole job here, so you say yes at your computer: ${server.ports.command} approve ${short_code}`,
          );
        // Nobody says yes to what they cannot read (plan §13): neither to a question with a hidden secret in it, nor to a change of which
        // this phone was not given every line.
        if (
          isYes &&
          session.device !== null &&
          (await server.cleaner.value(shown(approval, short_code))).isChanged
        )
          throw new ApiError(
            403,
            "ERR_NEEDS_TERMINAL",
            `a secret is hidden in this question here, so you say yes at your computer: ${server.ports.command} approve ${short_code}`,
          );
        if (
          isYes &&
          session.device !== null &&
          (askedChange(approval) !== null || askedFiles(approval) !== null) &&
          given.get(session)?.has(approval.payload_sha256) !== true
        )
          throw new ApiError(
            403,
            "ERR_NEEDS_TERMINAL",
            `this phone was not given every line of the change, so you say yes at your computer: ${server.ports.command} approve ${short_code}`,
          );
        if (rule !== null) await withoutSecret(approval, short_code);
        // The rule goes first: when it cannot be written, the question still stands there. Whoever works on the run looks at the rules again
        // after the answer, and needs no approval then.
        if (
          rule !== null &&
          (await told(() => ruleOf(run).keep(approval, runOf(run), rule))) === null
        )
          throw new ApiError(
            409,
            "ERR_STALE_BASE",
            "the rule is another one now. Look at it again",
          );
        const { status, decision_revision } = await change(answeringLine(session), (kernel) =>
          kernel.call("trust.approval_resolve", {
            command_id,
            approval_id,
            decision,
            // A device answers over its own connection, and the kernel records it as the device, not as the owner.
            decided_by:
              session.device === null
                ? { kind: "owner", id: "owner" }
                : { kind: "device", id: session.device.id },
            decided_by_surface: session.device === null ? "studio" : "mobile",
            decision_revision: seen.revision,
            ...(typed === null ? {} : { short_code: typed }),
            decided_utc: new Date(server.now()).toISOString(),
          }),
        );
        return { approval_id, status, decision_revision };
      },
    );
    return answer(c, decided, 200, decided.decision_revision);
  }

  /** A rule has words of the command, and its file is no place for a secret. The person could not read it here either. */
  async function withoutSecret(
    approval: ApprovalQuestion["approval"],
    short_code: string,
  ): Promise<void> {
    if ((await server.cleaner.value(shown(approval, short_code))).isChanged)
      throw new ApiError(
        409,
        "ERR_DENIED",
        "a stored secret stands in this command, so there can be no rule for it",
      );
  }

  /** A phone never comes here (`local` in the table), and neither does a question of no run. */
  function ruleOf(run: Run | null): AlwaysPort {
    const { always } = server.ports;
    if (always === undefined || run === null) throw notFound();
    return always;
  }

  /** What a phone has to know of itself, to say why it has no button or no question. The person at this computer needs none of it. */
  async function standingOf(
    session: Session,
    listed: Listed,
    open: OpenApprovals,
  ): Promise<PhoneStanding | null> {
    if (session.device === null) return null;
    const waiting = listed.questions.filter(({ approval }) =>
      allows(session.grant, approval.project_id),
    );
    const looked = await Promise.all(open.questions.map((one) => server.cleaner.value(one)));
    return {
      acts: await actsNow(server, session),
      at_computer: waiting.length - open.questions.length,
      hidden: open.questions
        .filter((_, at) => looked[at]?.isChanged === true)
        .map(({ approval_id }) => approval_id),
      jobs: open.questions.filter(isWorkingJob).map(({ approval_id }) => approval_id),
    };
  }

  /** The change of a question, exactly in the version that its seal names. What was given in full is kept: only then a phone says yes. */
  async function cardFor(session: Session, id: string): Promise<ChangeCard> {
    const { approval } = await openQuestion(session, id);
    const change_id = askedChange(approval);
    const { review } = server.ports;
    if (change_id === null || review === undefined) throw notFound();
    const facts = await review.present(change_id);
    const view = await review.diff(change_id);
    const { change: asked } = approval.payload as { readonly change?: Partial<ChangeVersion> };
    const isAsked = (one: ChangeVersion | null) =>
      one !== null &&
      one.candidate_id === change_id &&
      one.candidate_sha256 === asked?.candidate_sha256 &&
      one.baseline_sha256 === (asked?.baseline_sha256 ?? null);
    if (facts === null || !isAsked(facts) || (view.kind === "lines" && !isAsked(view.version)))
      throw new ApiError(409, "ERR_STALE_BASE", "the change is not as it was asked about");
    const why = await whyNotShown(view);
    const lines = why === null && view.kind === "lines" ? view.lines : null;
    if (lines !== null) gave(session, approval.payload_sha256);
    return {
      change_id,
      part: facts.artifact_id,
      ring: facts.ring,
      kind: { en: facts.kind.en, el: facts.kind.el },
      regression: facts.regression,
      critic: facts.critic,
      trial_cost_usd: facts.trial_cost_usd,
      saving_30d_usd: facts.saving_30d_usd,
      lines,
      why,
    };
  }

  /** The files of a question with their lines. As with a change of the harness, a phone says yes only when it was given all of them. */
  async function filesFor(session: Session, id: string): Promise<FilesCard> {
    const { approval } = await openQuestion(session, id);
    const files = await read(session.kernel, (kernel) => filesAsked(kernel, approval));
    if (files === null) throw notFound();
    const texts = files.flatMap(({ lines }) => lines.map(({ text }) => text));
    const letters = texts.reduce((sum, text) => sum + text.length, 0);
    const isLong = texts.length > MOST_CHANGE_LINES || letters > MOST_CHANGE_LETTERS;
    const is_too_long = session.device !== null && isLong;
    // A line with a secret that is stored by now comes covered from the kernel, and is not whole.
    const is_whole = isWhole(files) && !is_too_long;
    if (is_whole) gave(session, approval.payload_sha256);
    return {
      files: files.map(({ before_sha256, path, added, removed, missing, partial, why, lines }) => ({
        ...{ path, how: before_sha256 === null ? "new" : "changed", added, removed },
        ...{ lines: is_too_long ? [] : lines, missing, partial, why },
      })),
      ...{ is_whole, is_too_long },
    };
  }

  async function whyNotShown(
    view: Awaited<ReturnType<ChangeReview["diff"]>>,
  ): Promise<ChangeNotShown | null> {
    if (view.kind === "not_shown") return view.why;
    const { lines } = view;
    const letters = lines.reduce((sum, line) => sum + line.length, 0);
    if (lines.length === 0) return "not_text";
    if (lines.length > MOST_CHANGE_LINES || letters > MOST_CHANGE_LETTERS) return "too_big";
    // One text, so a secret that goes over two lines is found too.
    return (await server.cleaner.value(lines.join("\n"))).isChanged ? "secret" : null;
  }
}

function runOf(run: Run | null): Run {
  if (run === null) throw notFound();
  return run;
}

/** Why there can be no such rule is for the person to read. */
async function told<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    const { code, message } = (error ?? {}) as {
      readonly code?: unknown;
      readonly message?: unknown;
    };
    if (error instanceof ApiError || typeof code !== "string" || typeof message !== "string")
      throw error;
    throw new ApiError(409, code, message);
  }
}

/** The questions about a change, by their digest, of which a session was given every line. They go with the session. */
const given = new WeakMap<Session, Set<string>>();
const gave = (session: Session, digest: string): void => {
  given.set(session, (given.get(session) ?? new Set()).add(digest));
};

/**
 * The connection that answers a question. A paired device answers over its own connection, which the kernel checks by the device's
 * grant. The kernel lets only the owner and a device read the list of questions, so a device reads it over the owner's connection and
 * sees only the questions that name it (`visibleTo`).
 */
const answeringLine = (session: Session) => session.device?.line ?? session.kernel;

/** The questions that this session may see: all of them for the person at this computer, and for a device only its own. */
function visibleTo(session: Pick<Session, "device">, listed: Listed): readonly ApprovalQuestion[] {
  const { device } = session;
  if (device === null) return listed.questions;
  return listed.questions.filter((question) => question.owner_devices.includes(device.id));
}

/** For a question that is not open, and for one of a project that the session may not see, the answer is the same. */
async function openQuestion(
  session: Session,
  id: string,
): Promise<ApprovalQuestion & { readonly run: Run | null }> {
  const listed = await read(session.kernel, (kernel) => kernel.call("trust.approval_list", {}));
  const found = visibleTo(session, listed).find(({ approval }) => approval.approval_id === id);
  if (found === undefined || !allows(session.grant, found.approval.project_id))
    throw new ApiError(
      409,
      "ERR_NOT_OPEN",
      "no such question waits. It was answered, it has expired, or its run has ended",
    );
  const { run_id, project_id } = found.approval;
  const run = run_id === undefined ? null : await runFor(session, run_id);
  // The question and its run have to belong to the same project.
  if (run !== null && run.project_id !== project_id)
    throw new ApiError(409, "ERR_APPROVAL_TAMPERED", "the question does not belong to its run");
  return { ...found, run };
}

/** What waits for an answer, as this session may see it. Whoever shows questions asks here, so no route shows a device those of others. */
export function openQuestions(
  session: Pick<Session, "device" | "grant">,
  listed: Listed,
  now: number,
): OpenApprovals {
  const { grant } = session;
  const { tampered, fault } = listed;
  return {
    questions: visibleTo(session, listed)
      .filter(({ approval }) => allows(grant, approval.project_id))
      .map(({ approval, short_code }) => shown(approval, short_code))
      .sort((a, b) => Date.parse(a.expires_at_utc) - Date.parse(b.expires_at_utc)),
    // Nobody can say to which project a changed question belongs, so only a session for all projects hears which one it is.
    tampered: grant.projects === null ? tampered : [],
    fault,
    now: new Date(now).toISOString(),
  };
}

function shown(approval: ApprovalQuestion["approval"], short_code: string): Question {
  const { nonce: _nonce, receipt_mac: _mac, ...rest } = approval;
  const files = askedFiles(approval)?.files.map(({ path }) => path);
  const network = networkAsked(approval.payload);
  return {
    ...{ ...rest, short_code, change_id: askedChange(approval) },
    together: togetherIn(approval),
    ...(network === null ? {} : { network }),
    ...(files === undefined ? {} : { files }),
  };
}
