/**
 * Questions to the person, and the answers (plan Appendix B and C). The page sends back what it has shown: the revision and the digest of
 * the question. The kernel has the last word. It looks at the record itself and takes one answer only, whichever page or terminal is first.
 */
import { type ApprovalQuestion, askedChange, isWorkingJob } from "@harness/protocol";
import { textIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import { allows, type Session } from "../sessions.ts";
import type { Decided, OpenApprovals, Question, Run } from "../wire.ts";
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
    return answer(c, openQuestions(session, listed, server.now()));
  });
  route(app, server, "POST", "/api/v1/approvals/:id/approve", (c, session, input) =>
    decide(c, session, input, true),
  );
  route(app, server, "POST", "/api/v1/approvals/:id/deny", (c, session, input) =>
    decide(c, session, input, false),
  );

  async function decide(c: Request, session: Session, input: Input, isYes: boolean) {
    const approval_id = idIn(c);
    const command_id = input.commandId;
    const seen = {
      revision: requireRevision(input),
      digest: textIn(input.fields, "payload_sha256", 64),
    };
    const decision = isYes ? "approved" : "denied";
    const decided = await server.commands.once(
      session,
      command_id,
      { act: decision, approval_id, ...seen },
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
        // No route shows a device the lines of a change, and nobody says yes to what they cannot read (plan §13). A job that works stays when
        // the phone is gone, and the kernel takes no yes of a device to it.
        const forComputer =
          askedChange(approval) !== null ? "change" : isWorkingJob(approval) ? "job" : null;
        if (isYes && session.device !== null && forComputer !== null)
          throw new ApiError(
            403,
            "ERR_NEEDS_TERMINAL",
            `a phone cannot show the whole ${forComputer} here, so you say yes at your computer: ${server.ports.command} approve ${short_code}`,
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
            decided_utc: new Date(server.now()).toISOString(),
          }),
        );
        return { approval_id, status, decision_revision };
      },
    );
    return answer(c, decided, 200, decided.decision_revision);
  }
}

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
  return { ...rest, short_code, change_id: askedChange(approval) };
}
