/**
 * What the harness changed in itself (plan §10.1, §10.4, §10.5), the newest first: what it was, why, what it promised and what came of it, and
 * the one button that takes it back. What was refused, is not decided or still waits has changed nothing, so it stands on pages of its own.
 */
import { isDamaged, standingOf } from "@harness/bff/wire";
import { expectedOf, idOf } from "@harness/cli/history/about";
import { reasonText } from "@harness/cli/history/reasons";
import type { ContractTypes, Proposal } from "@harness/protocol";
import type { PageProps } from "../../app/page-entry.ts";
import { linkTo } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import { useLayout } from "../../ui/layout.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { Fact, Facts } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { ChangeLine, OlderChanges, useChanges } from "./change-line.tsx";
import { useChangeWords } from "./change-words.ts";
import { LearnPage } from "./head.tsx";
import { Measures, useAccounts } from "./measures.tsx";
import { TakeBack } from "./take-back.tsx";
import { useLearnWords } from "./words.ts";

type Status = ContractTypes["CandidateStatus"];

/** What is or was in use, or can come into use without another yes. */
const SEEN: ReadonlySet<Status> = new Set([
  "approved",
  "shadow",
  "canary",
  "promoted",
  "rolled_back",
]);

export default function Changes(_: PageProps) {
  const words = useLearnWords();
  const changeWords = useChangeWords();
  const found = useChanges();
  const accounts = useAccounts();
  return (
    <LearnPage path="/learn" about={words.changes.about}>
      <Loaded found={found}>
        {(all) => {
          const seen = all.filter((one) => SEEN.has(standingOf(one)));
          return (
            <Part title={changeWords.changes} about={words.changes.measures}>
              {seen.length === 0 && !found.isMore ? (
                <Empty title={changeWords.noChanges}>
                  <p>{words.change.noneAbout}</p>
                </Empty>
              ) : (
                <ul>
                  {seen.map((one) => (
                    <ChangeLine key={idOf(one)} one={one}>
                      {!isDamaged(one) && <Bargain one={one} accounts={accounts.data} />}
                      <TakeBack one={one} />
                    </ChangeLine>
                  ))}
                </ul>
              )}
              <OlderChanges found={found} />
              <p className="text-secondary">
                {words.changes.others}{" "}
                <a {...linkTo("/learn/refused")} className="underline underline-offset-4">
                  {words.changes.toRefused}
                </a>
                {", "}
                <a {...linkTo("/learn/approve")} className="underline underline-offset-4">
                  {words.changes.toApprove}
                </a>
                .
              </p>
            </Part>
          );
        }}
      </Loaded>
    </LearnPage>
  );
}

/** Why it was made, what it promised, and what came of it. */
function Bargain({
  one,
  accounts,
}: {
  one: Proposal;
  accounts: Parameters<typeof Measures>[0]["accounts"];
}) {
  const changeWords = useChangeWords();
  const words = useLearnWords().changes;
  const language = useLayout((layout) => layout.language);
  const deltas = useDeltas();
  const cameOf = useCame();
  const promised = [...expectedOf(one, language, changeWords), ...deltas(one, "expected")];
  return (
    <>
      <Facts>
        {standingOf(one) === "rolled_back" && one.reason !== null && (
          <Fact name={changeWords.reason}>{exposed(reasonText(one.reason, language))}</Fact>
        )}
        <Fact name={changeWords.why}>{exposed(one.contract.weakness)}</Fact>
        <Fact name={words.promised}>
          {promised.length === 0 ? words.nothingPromised : `${promised.join(", ")}.`}
        </Fact>
        <Fact name={words.came}>{cameOf(one)}</Fact>
      </Facts>
      <Measures proposal={one} accounts={accounts} />
    </>
  );
}

/** By how much a task became dearer or slower, as a share. */
function useDeltas() {
  const words = useLearnWords().changes;
  const format = useFormat();
  return ({ contract }: Proposal, side: "expected" | "actual"): string[] => {
    const [cost, time] =
      side === "expected"
        ? [contract.expected_cost_delta, contract.expected_time_delta]
        : [contract.result?.actual_cost_delta, contract.result?.actual_time_delta];
    const share = (value: number) => format.percent(Math.abs(value));
    return [
      ...(cost == null ? [] : [words.cost(share(cost), Math.sign(cost))]),
      ...(time == null ? [] : [words.time(share(time), Math.sign(time))]),
    ];
  };
}

/** What the kernel has measured since. It writes that down when a change ends its way, and says where the numbers are from. */
function useCame() {
  const words = useLearnWords().changes;
  const deltas = useDeltas();
  return (one: Proposal): string => {
    const { result, expected_fixes } = one.contract;
    if (result === undefined) return words.notYet;
    const { notes, fixes_confirmed, regressions_seen } = result;
    const sessions = /in (\d+) sessions of the canary$/.exec(notes)?.[1];
    if (sessions === undefined && notes === "nothing was measured" && regressions_seen === 0)
      return words.notYet;
    const from =
      sessions !== undefined
        ? words.fromTalks(Number(sessions))
        : notes === "measured in the trial of the gate"
          ? words.fromTrial
          : "";
    const all = [
      ...(expected_fixes.length === 0
        ? []
        : [words.repaired(fixes_confirmed, expected_fixes.length)]),
      words.worse(regressions_seen),
      ...deltas(one, "actual"),
    ];
    return `${all.join(", ")}. ${from}`.trim();
  };
}
