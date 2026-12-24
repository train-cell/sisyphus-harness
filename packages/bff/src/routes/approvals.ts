/**
 * Questions to the person, and the answers (plan Appendix B and C). The page sends back what it has shown: the revision and the digest of
 * the question. The kernel has the last word. It looks at the record itself and takes one answer only, whichever page or terminal is first.
 */
import type { ApprovalQuestion } from "@harness/protocol";
import { bodyOf, commandIn, numberIn, textIn } from "../body.ts";
import { ApiError } from "../errors.ts";
import { change, read, runFor } from "../kernel.ts";
import { allows, type Grant, type Session } from "../sessions.ts";
import type { Decided, OpenApprovals, Question, Run } from "../wire.ts";
import { idIn } from "./runs.ts";
import { type App, answer, type Request, route, type Server } from "./web.ts";

interface Listed {
  readonly questions: readonly ApprovalQuestion[];
  readonly tampered: readonly string[];
  readonly fault: string | null;
}

export function approvalRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/approvals", async (c, session) => {
    const listed = await read(session.kernel, (kernel) => kernel.call("trust.approval_list", {}));
    return answer(c, openQuestions(listed, session.grant, server.now()));
  });
  route(app, server, "POST", "/approvals/:id/approve", (c, session) => decide(c, session, true));
  route(app, server, "POST", "/approvals/:id/deny", (c, session) => decide(c, session, false));

  async function decide(c: Request, session: Session, isYes: boolean): Promise<Response> {
    const fields = await bodyOf(c.req.raw, ["command_id", "expected_revision", "payload_sha256"]);
    const approval_id = idIn(c);
    const command_id = commandIn(fields);
    const seen = {
      revision: numberIn(fields, "expected_revision"),
      digest: textIn(fields, "payload_sha256", 64),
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
        const { status, decision_revision } = await change(session.kernel, (kernel) =>
          kernel.call("trust.approval_resolve", {
            command_id,
            approval_id,
            decision,
            decided_by: { kind: "owner", id: "owner" },
            decided_by_surface: "studio",
            decision_revision: seen.revision,
            decided_utc: new Date(server.now()).toISOString(),
          }),
        );
        return { approval_id, status, decision_revision };
      },
    );
    return answer(c, decided);
  }
}

/** For a question that is not open, and for one of a project that the session may not see, the answer is the same. */
async function openQuestion(
  session: Session,
  id: string,
): Promise<ApprovalQuestion & { readonly run: Run | null }> {
  const { questions } = await read(session.kernel, (kernel) =>
    kernel.call("trust.approval_list", {}),
  );
  const found = questions.find(({ approval }) => approval.approval_id === id);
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

export function openQuestions(listed: Listed, grant: Grant, now: number): OpenApprovals {
  const { questions, tampered, fault } = listed;
  return {
    questions: questions
      .filter(({ approval }) => allows(grant, approval.project_id))
      .map(({ approval, short_code }) => shown(approval, short_code))
      .sort((a, b) => (a.expires_at_utc < b.expires_at_utc ? -1 : 1)),
    // Nobody can say to which project a changed question belongs, so only a session for all projects hears which one it is.
    tampered: grant.projects === null ? tampered : [],
    fault,
    now: new Date(now).toISOString(),
  };
}

function shown(approval: ApprovalQuestion["approval"], short_code: string): Question {
  const { nonce: _nonce, receipt_mac: _mac, ...rest } = approval;
  return { ...rest, short_code };
}
