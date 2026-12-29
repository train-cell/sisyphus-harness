/**
 * What a change has cost and what it saves (plan §10.5): tokens, money and minutes stand side by side, and nobody adds them, because no one of
 * them can be paid with another. What nobody has measured says so and is never a zero.
 */
import { shortChange } from "@harness/cli/history/about";
import type { MethodResults, Proposal } from "@harness/protocol";
import type { ReactNode } from "react";
import { useRead } from "../../api/read.ts";
import { useFormat } from "../../ui/format.ts";
import { Box } from "../../ui/parts.tsx";
import { useChangeWords } from "./change-words.ts";
import { useLearnWords } from "./words.ts";

type Accounts = MethodResults["promotion.accounts"];
type Account = Accounts["accounts"][number];

/** The most that the kernel tells at once. */
const TRIALS = 200;

/** What the trial of each change has cost and saved, by the change. */
export const useAccounts = () => useRead<Accounts>(`/evolve/economics?limit=${TRIALS}`);

export function Measures({
  proposal: { candidate, economics },
  accounts,
}: {
  proposal: Proposal;
  accounts: Accounts | undefined;
}) {
  const words = useLearnWords().measures;
  const money = useMoney();
  const account = accounts?.accounts.find((one) => one.candidate_id === candidate.candidate_id);
  // A trial of which nobody has reported a request has cost what nobody knows, and no zero.
  const used = account !== undefined && account.cost.tokens > 0 ? account.cost : undefined;
  const saving = account?.saving ?? null;
  // The kernel says zero as long as the difference can be luck (`savings.rs`).
  const proven = (amount: number, said: string) => (amount === 0 ? words.notProven : said);
  const rows: readonly (readonly [name: string, ...cells: readonly ReactNode[]])[] = [
    [
      words.spent,
      money.count(used?.tokens ?? economics.trial_cost_tokens),
      used === undefined ? money.plain(economics.trial_cost_usd) : money.spent(used),
      money.count(economics.trial_cost_minutes),
    ],
    [
      words.promised,
      money.count(economics.expected_saving_30d_tokens),
      money.plain(economics.expected_saving_30d_usd),
      money.count(economics.expected_saving_30d_minutes),
    ],
    [
      words.saved,
      saving === null
        ? money.count(economics.measured_saving_30d_tokens)
        : proven(saving.saved.tokens, money.count(saving.saved.tokens)),
      saving === null
        ? money.plain(economics.measured_saving_30d_usd)
        : saving.each.cost_usd === null
          ? words.notMeasured
          : proven(saving.saved.cost_usd, money.spent(saving.saved)),
      money.count(economics.measured_saving_30d_minutes),
    ],
  ];
  // Each change of the page has such a table, so its name says of which one it is.
  const label = `${words.caption}: ${shortChange(candidate.candidate_id)}`;
  const measures = [words.tokens, words.money, words.minutes];
  return (
    <Box label={label} className="rounded-md border border-subtle">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">{label}</caption>
        {/* On a narrow window each number stands in a line of its own beside its measure, so no word breaks in the middle. */}
        <thead className="bg-elevated text-secondary max-sm:sr-only">
          <tr>
            <td />
            {measures.map((name) => (
              <th key={name} scope="col" className="px-3 py-1.5 text-end font-medium">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, ...cells]) => (
            <tr
              key={name}
              className="border-t border-subtle align-top max-sm:block max-sm:py-1.5 max-sm:first:border-t-0"
            >
              <th
                scope="row"
                className="px-3 py-1.5 text-start font-normal text-secondary max-sm:block max-sm:py-0.5"
              >
                {name}
              </th>
              {measures.map((measure, at) => (
                <td
                  key={measure}
                  className="px-3 py-1.5 text-end tabular-nums max-sm:flex max-sm:flex-wrap max-sm:justify-between max-sm:gap-x-4 max-sm:py-0.5"
                >
                  <span aria-hidden="true" className="text-secondary sm:hidden">
                    {measure}
                  </span>
                  <span>{cells[at]}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}

/** Money as the terminal says it: a price that nobody knows is not nothing. */
export function useMoney() {
  const words = useLearnWords().measures;
  const { atLeast, noPrice } = useChangeWords();
  const format = useFormat();
  return {
    count: (value: number | null | undefined) =>
      value == null ? words.notMeasured : format.number(value),
    plain: (usd: number | null | undefined) =>
      usd == null ? words.notMeasured : format.money(usd),
    // Tokens that nobody has billed are work of a model on this computer, and that is not free (plan §11.3).
    spent: ({ tokens, cost_usd, is_cost_known }: Account["cost"]) => {
      if (is_cost_known && (cost_usd > 0 || tokens === 0)) return format.money(cost_usd);
      return cost_usd === 0 ? noPrice : atLeast(format.money(cost_usd));
    },
  };
}
