/**
 * The cards of the changes that wait for the owner (plan §13 function 3, Appendix B, decision D67).
 *
 * When a device of the owner answers here, the kernel is asked for a question about the change (`promotion.ask_owner`), and the card has the
 * code of that question. A question lives a day, and it ends earlier when what it says is not so any more. The change then gets a new card with
 * the code of the new question. Without a device, and for a change that only the computer can decide, the card names the command to type there.
 */
import { type ApprovalQuestion, askedChange, KernelError } from "@harness/protocol";
import {
  type AtComputer,
  type CardDesk,
  type ChangeVersion,
  isSame,
  makeCard,
  openQuestions,
} from "./approvals.ts";
import { type ChangeFacts, cardOf, commandFor, isCard, type ReviewPort } from "./review.ts";

/** What the kernel says about a change that will never be a question for a phone. Everything else is asked again in the next pass. */
const ONLY_AT_COMPUTER: Readonly<Record<string, AtComputer>> = {
  ERR_OWNER_MERGES: "core",
  ERR_ASKS_FOR_RIGHTS: "rights",
  ERR_STALE_BASE: "refused",
  ERR_APPROVAL_TAMPERED: "refused",
  ERR_ARTIFACT_CORRUPT: "refused",
  ERR_ARTIFACT_PATH: "refused",
  ERR_LEDGER_CORRUPT: "refused",
  ERR_MANIFEST_MISMATCH: "refused",
  // The change was found a moment before. What is not there are its files.
  ERR_NOT_FOUND: "refused",
};

const versionOf = ({
  candidate_id,
  candidate_sha256,
  baseline_sha256,
}: ChangeVersion): ChangeVersion => ({ candidate_id, candidate_sha256, baseline_sha256 });

/** Whether an open question is about this version and takes the answer of this device. */
function isAbout(
  { approval, owner_devices }: ApprovalQuestion,
  version: ChangeVersion,
  device: string,
): boolean {
  if (askedChange(approval) === null || !owner_devices.includes(device)) return false;
  const { change } = approval.payload as { readonly change?: ChangeVersion };
  return (
    change !== undefined &&
    isSame({ ...change, baseline_sha256: change.baseline_sha256 ?? null }, version)
  );
}

/**
 * Sends a card for each change that waits and has none yet, to the owner's chat. `device` is the device of the owner that answers here, or null.
 * A change that cannot be asked about at this moment keeps no other one from its card: it is told at the end, and the next pass tries again.
 */
export async function sendNewChangeCards(
  desk: CardDesk,
  port: ReviewPort,
  device: string | null,
): Promise<void> {
  const waiting = (await port.waiting()).filter(isCard);
  if (waiting.length === 0) return;
  const open = device === null ? [] : await openQuestions(desk.kernel);
  let fault: KernelError | undefined;
  for (const facts of waiting) {
    try {
      if (device === null) await cardWithoutDevice(desk, facts);
      else await cardWithDevice(desk, facts, device, open);
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      fault ??= error;
    }
  }
  if (fault !== undefined) throw fault;
}

/** Nobody answers here, so one card for each version is enough, whatever is written on it. */
async function cardWithoutDevice(desk: CardDesk, facts: ChangeFacts): Promise<void> {
  if (desk.book.ofChange(facts).length > 0) return;
  const isCore = facts.ring === "ring_1" || facts.decides === "owner_merge";
  await computerCard(desk, facts, isCore ? "core" : "no_device", false);
}

async function cardWithDevice(
  desk: CardDesk,
  facts: ChangeFacts,
  device: string,
  open: readonly ApprovalQuestion[],
): Promise<void> {
  const { kernel, book } = desk;
  const { candidate_id } = facts;
  // What only the computer decides stays so, whatever device is paired since.
  if (book.ofChange(facts).some(({ why }) => why !== undefined && why !== "no_device")) return;
  const hasCard = ({ approval }: ApprovalQuestion) =>
    book.byApproval(approval.approval_id) !== undefined;
  if (open.some((question) => isAbout(question, facts, device) && hasCard(question))) return;
  let question: ApprovalQuestion;
  try {
    question = await kernel.call("promotion.ask_owner", { candidate_id });
  } catch (error) {
    if (!(error instanceof KernelError) || error.outcome !== "answered") throw error;
    // Somebody has decided the change since it was read.
    if (error.code === "ERR_INVALID_TRANSITION") return;
    const why = ONLY_AT_COMPUTER[error.code];
    if (why === undefined) throw error;
    return computerCard(desk, facts, why, true);
  }
  // The change or the mark of the device has moved between the two looks: the next pass sees both as they are.
  if (hasCard(question) || !isAbout(question, facts, device)) return;
  const [n, old] = [book.next(), book.newestOf(candidate_id)];
  const next = { at: "phone", code: question.short_code } as const;
  await makeCard(desk, {
    n,
    approval_id: question.approval.approval_id,
    text: cardOf(`SIS-${n}`, facts, next, old === undefined ? undefined : `SIS-${old.n}`),
    change: versionOf(facts),
  });
}

async function computerCard(
  desk: CardDesk,
  facts: ChangeFacts,
  why: AtComputer,
  takesNo: boolean,
): Promise<void> {
  const [n, old] = [desk.book.next(), desk.book.newestOf(facts.candidate_id)];
  const next = { at: "computer", why, command: commandFor("approve", facts), takesNo } as const;
  await makeCard(desk, {
    n,
    approval_id: `change:${facts.candidate_id}`,
    text: cardOf(`SIS-${n}`, facts, next, old === undefined ? undefined : `SIS-${old.n}`),
    change: versionOf(facts),
    why,
  });
}
