/**
 * The changes that wait for the owner, read from the kernel for the WhatsApp channel (plan §13 function 3, R3). The channel does not import
 * this program: the port is given to it. Every read is the kernel's; nothing here decides a change.
 */

import type {
  ChangeFacts,
  DiffView,
  MovedChange,
  MovedStatus,
  ReviewPort,
  Ring,
} from "@harness/gateways/whatsapp";
import { isPrivateFile } from "@harness/importers";
import {
  type KernelClient,
  KernelError,
  type Proposal,
  type ProposalPage,
} from "@harness/protocol";
import type { Language } from "../history/language.ts";
import { filesOfChange } from "../history/lines.ts";
import { wordsIn } from "../history/words.ts";

const PAGE = 100;

/** The statuses of a change that has moved: being tried, in use, or taken back (the digest reads these). */
const MOVED: readonly MovedStatus[] = ["evaluating", "shadow", "canary", "promoted", "rolled_back"];

interface GateDecision {
  readonly decides: "automatic" | "owner" | "owner_merge";
  readonly checks: readonly { readonly check: string; readonly state: string }[];
}

/** Every proposal of the kernel with this status, or of one artifact, page by page. */
async function everyProposal(
  system: KernelClient,
  filter: {
    readonly status?: "awaiting_approval" | MovedStatus;
    readonly artifact_id?: string;
  },
): Promise<Proposal[]> {
  const found: Proposal[] = [];
  let cursor: string | null = null;
  do {
    const page = (await system.call("promotion.candidates", {
      limit: PAGE,
      cursor,
      ...filter,
    })) as unknown as ProposalPage;
    found.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}

/** The lines that a person reads, one for each change of a file, with the sign of each line. */
function linesOf(files: Awaited<ReturnType<typeof filesOfChange>>): DiffView {
  if (files.some((file) => isPrivateFile(file.path))) return { kind: "not_shown", why: "secret" };
  if (files.some((file) => file.why !== null && file.lines.length === 0))
    return { kind: "not_shown", why: "not_text" };
  const lines = files.flatMap((file) => [
    `${file.path} (${file.how}, +${file.added} -${file.removed})`,
    ...file.lines.map((line) => `${line.sign}${line.text}`),
  ]);
  return { kind: "lines", lines };
}

/** What the change is about, as the terminal says it. */
const kindIn = (language: Language, { artifact_type }: Proposal["candidate"]): string =>
  wordsIn(language).kinds[artifact_type] ?? artifact_type.replaceAll("_", " ");

export function reviewPort(system: KernelClient, appHome: string): ReviewPort {
  const factsOf = async (proposal: Proposal): Promise<ChangeFacts> => {
    const { candidate } = proposal;
    const decision = (await system.call("promotion.decision", {
      candidate_id: candidate.candidate_id,
    })) as GateDecision | null;
    const regression = decision?.checks.find((check) => check.check === "regression")?.state;
    return {
      candidate_id: candidate.candidate_id,
      artifact_id: candidate.artifact_id,
      ring: candidate.trust_ring as Ring,
      kind: { en: kindIn("en", candidate), el: kindIn("el", candidate) },
      // The label of the change is its artifact: the summary of the kernel is free text of its own shape.
      summary: candidate.artifact_id,
      status: candidate.status,
      candidate_sha256: candidate.candidate_sha256,
      baseline_sha256: candidate.baseline_sha256 ?? null,
      decides: decision?.decides ?? null,
      regression: (regression as ChangeFacts["regression"]) ?? null,
      critic: candidate.critic_verdict ?? null,
      trial_cost_usd: proposal.economics.trial_cost_usd ?? null,
      saving_30d_usd: proposal.economics.measured_saving_30d_usd ?? null,
    };
  };
  const proposalOf = async (candidate_id: string): Promise<Proposal | null> => {
    let artifact_id: string;
    try {
      const story = (await system.call("promotion.rollout", { candidate_id })) as unknown as {
        artifact_id: string;
      };
      artifact_id = story.artifact_id;
    } catch (error) {
      if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return null;
      throw error;
    }
    const found = await everyProposal(system, { artifact_id });
    return found.find((proposal) => proposal.candidate.candidate_id === candidate_id) ?? null;
  };
  return {
    async waiting() {
      const proposals = await everyProposal(system, { status: "awaiting_approval" });
      return Promise.all(proposals.map(factsOf));
    },
    async present(candidate_id) {
      const proposal = await proposalOf(candidate_id);
      return proposal === null ? null : factsOf(proposal);
    },
    async diff(candidate_id) {
      const proposal = await proposalOf(candidate_id);
      if (proposal === null) return { kind: "not_shown", why: "not_text" };
      return linesOf(await filesOfChange(system, appHome, proposal));
    },
    async moved() {
      const found: MovedChange[] = [];
      for (const status of MOVED) {
        for (const proposal of await everyProposal(system, { status })) {
          const facts = await factsOf(proposal);
          const reason =
            status === "rolled_back"
              ? ((
                  (await system.call("promotion.rollout", {
                    candidate_id: facts.candidate_id,
                  })) as unknown as { reason: string | null }
                ).reason ?? null)
              : null;
          found.push({
            candidate_id: facts.candidate_id,
            ring: facts.ring,
            kind: facts.kind,
            summary: facts.summary,
            status,
            decides: facts.decides,
            updated_ms: Date.parse(proposal.candidate.updated_at),
            reason,
          });
        }
      }
      return found;
    },
  };
}
