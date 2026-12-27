/** The `promotion.*` methods: what the self-upgrade engine wants to change, what the gate says about it and why (plan §10.1, §10.3, H10, H11). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import type { Page } from "./page.ts";
import { OWNER_SYSTEM, OWNER_SYSTEM_DEVICE, type Specs, SYSTEM } from "./shape.ts";

/** One exact model that wrote a part of a change. */
export interface ChangeAuthor {
  readonly provider_id: string;
  readonly model_id: string;
  readonly version: string;
  readonly quantization?: string | null;
}

export interface ProposeRequest {
  /** The trial that the limits have admitted for this case and this artifact. */
  readonly trial_id: string;
  readonly cluster_id: string;
  readonly artifact_id: string;
  /** The staged version that the change makes. */
  readonly sha256: string;
  /** The live version that it starts from. Null for a new part. */
  readonly baseline_sha256: string | null;
  /** Empty when no model wrote any of it. */
  readonly authors: readonly ChangeAuthor[];
  readonly contract: ContractTypes["ChangeContract"];
  readonly economics: ContractTypes["EvolutionEconomics"];
}

export interface Proposal {
  readonly candidate: ContractTypes["EvolutionCandidate"];
  readonly contract: ContractTypes["ChangeContract"];
  readonly economics: ContractTypes["EvolutionEconomics"];
  readonly trial_id: string;
  /** The digest of the new content as a person reads it, by which the same change is known again. */
  readonly change_key: string;
  readonly authors: ChangeAuthor[];
  /** Why it was rejected, or why nobody could decide. */
  readonly reason: string | null;
  /** Its trial was over before the last word of the gate. The same change may come again. */
  readonly is_untried: boolean;
}

/** What the kernel has made of a proposal. */
export interface Proposed extends Proposal {
  /** The engine has said that the change need not pay for itself, and the kernel knows no case that says so. In English. */
  readonly no_exemption: string | null;
}

/** A proposal whose rows cannot be read. It can only be rejected. */
export interface UnreadableProposal {
  readonly candidate_id: string;
  readonly artifact_id: string;
  readonly cluster_id: string;
  readonly candidate_sha256: string;
  /** While it is open, no other change of the artifact is taken. */
  readonly status: string;
  readonly problem: string;
}

/** Every proposal of a page is in one of the two lists. A page can end before its limit, and the cursor goes on. */
export interface ProposalPage extends Page<Proposal> {
  readonly unreadable: UnreadableProposal[];
}

export interface CandidatesRequest {
  readonly limit: number;
  readonly cursor?: string | null;
  readonly artifact_id?: string | null;
  readonly cluster_id?: string | null;
  readonly status?: ContractTypes["CandidateStatus"] | null;
}

export interface CandidateRejection {
  readonly candidate_id: string;
  readonly reason: string;
  /** Its trial is over for a reason that is not about it. It makes room, and the same change may come again. */
  readonly is_untried?: boolean;
}

/** A candidate, and the trial that was registered for it. */
export interface TrialRef {
  readonly candidate_id: string;
  readonly experiment_id: string;
}

export interface EvaluateRequest extends TrialRef {
  /** Nobody will do more for this trial. What is still open then stays undecided. */
  readonly is_last?: boolean;
}

export interface Evaluated {
  readonly decision: ContractTypes["GateDecision"];
  readonly proposal: Proposal;
}

/** A candidate that has ended for good. */
export interface EndedCandidate {
  readonly candidate_id: string;
  readonly status: ContractTypes["CandidateStatus"];
  readonly reason: string;
}

export interface PromotionMethods {
  "promotion.propose": { params: ProposeRequest; result: Proposed };
  "promotion.candidates": { params: CandidatesRequest; result: ProposalPage };
  "promotion.reject": { params: CandidateRejection; result: EndedCandidate };
  /** The kernel starts the kit for plugins on the version of this candidate. The answer is the receipt that the gate reads. */
  "promotion.check_part": {
    params: { readonly candidate_id: string };
    result: ContractTypes["ConformanceReceipt"];
  };
  "promotion.evaluate": { params: EvaluateRequest; result: Evaluated };
  /** The newest word of the gate. null: it has not said anything about this candidate. */
  "promotion.decision": {
    params: { readonly candidate_id: string };
    result: ContractTypes["GateDecision"] | null;
  };
  "promotion.ask_critic": { params: TrialRef; result: { readonly goal: string } };
}

/** The gate reads every attempt of a trial and draws from them some thousand times. */
const GATE_MS = 630_000;
/** The kit for plugins has ten minutes. The judge of the core runs every test and has three hours. Then each has some time to end what it has started. */
const KIT_MS = 3 * 3_600_000 + 240_000;

const author = object<ChangeAuthor>({
  provider_id: str,
  model_id: str,
  version: str,
  quantization: optional(nullable(str)),
});

const members = {
  candidate: contract("EvolutionCandidate"),
  contract: contract("ChangeContract"),
  economics: contract("EvolutionEconomics"),
  trial_id: str,
  change_key: str,
  authors: list(author),
  reason: nullable(str),
  is_untried: bool,
};
const proposal = object<Proposal>(members);

export const promotionSpecs: Specs<PromotionMethods> = {
  "promotion.propose": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ProposeRequest", result: "Proposed" },
    params: object<ProposeRequest>({
      trial_id: str,
      cluster_id: str,
      artifact_id: str,
      sha256: str,
      baseline_sha256: nullable(str),
      authors: list(author),
      contract: contract("ChangeContract"),
      economics: contract("EvolutionEconomics"),
    }),
    result: object<Proposed>({ ...members, no_exemption: nullable(str) }),
  },
  "promotion.candidates": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "CandidatesRequest", result: "ProposalPage" },
    params: object<CandidatesRequest>({
      limit: int,
      cursor: optional(nullable(str)),
      artifact_id: optional(nullable(str)),
      cluster_id: optional(nullable(str)),
      status: optional(nullable(contract("CandidateStatus"))),
    }),
    result: object<ProposalPage>({
      items: list(proposal),
      unreadable: list(
        object<UnreadableProposal>({
          candidate_id: str,
          artifact_id: str,
          cluster_id: str,
          candidate_sha256: str,
          status: str,
          problem: str,
        }),
      ),
      next_cursor: nullable(str),
    }),
  },
  "promotion.reject": {
    principals: OWNER_SYSTEM_DEVICE,
    writes: true,
    repeat: "command_id",
    types: { params: "CandidateRejection", result: "EndedCandidate" },
    params: object<CandidateRejection>({
      candidate_id: str,
      reason: str,
      is_untried: optional(bool),
    }),
    result: object<EndedCandidate>({
      candidate_id: str,
      status: contract("CandidateStatus"),
      reason: str,
    }),
  },
  "promotion.check_part": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "CandidateRef", result: "ConformanceReceipt" },
    params: object<{ readonly candidate_id: string }>({ candidate_id: str }),
    result: contract("ConformanceReceipt"),
    deadlineMs: KIT_MS,
  },
  "promotion.evaluate": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "EvaluateRequest", result: "Evaluated" },
    params: object<EvaluateRequest>({
      candidate_id: str,
      experiment_id: str,
      is_last: optional(bool),
    }),
    result: object<Evaluated>({ decision: contract("GateDecision"), proposal }),
    deadlineMs: GATE_MS,
  },
  "promotion.decision": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "CandidateRef", result: "GateDecision|null" },
    params: object<{ readonly candidate_id: string }>({ candidate_id: str }),
    result: nullable(contract("GateDecision")),
  },
  "promotion.ask_critic": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "TrialRef", result: "CriticQuestion" },
    params: object<TrialRef>({ candidate_id: str, experiment_id: str }),
    result: object<{ readonly goal: string }>({ goal: str }),
    deadlineMs: GATE_MS,
  },
};
