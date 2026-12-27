/**
 * A change of the harness itself on the card of its question (plan H15, D67): what was measured of it, the word of the critic, and every
 * line. When the phone cannot show every line it says why, and the yes is said at the computer.
 */
import type { ChangeCard, Question } from "@harness/bff/wire";
import { exposedInText, exposedName } from "../ui/text.ts";
import { useLive } from "./context.ts";
import { State } from "./icons.tsx";
import { usePolled } from "./poll.ts";

export interface Change {
  readonly card: ChangeCard | undefined;
  readonly failure: unknown;
}

/** Read once for each question: a version of a change never changes, and the server refuses another one. */
export function useChangeCard({ approval_id, change_id }: Question): Change {
  const path = change_id === null ? null : `/approvals/${encodeURIComponent(approval_id)}/change`;
  const { data, failure } = usePolled<ChangeCard>(path, 0);
  return { card: data, failure };
}

const signOf = (line: string): "added" | "removed" | "same" =>
  line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "same";

export function ChangeFacts({ change: { card, failure } }: { readonly change: Change }) {
  const { words, language } = useLive();
  const say = words.change;
  if (card === undefined)
    return failure === undefined ? (
      <State sign="wait" role="status">
        {say.loading}
      </State>
    ) : (
      <State sign="fail" role="alert">
        {say.failed}
      </State>
    );
  const { regression, critic, lines, why } = card;
  const usd = (value: number | null) => (value === null ? say.notMeasured : words.money(value));
  return (
    <>
      <dl>
        <dt>{say.part}</dt>
        <dd>{`${exposedName(card.part)} (${card.kind[language]})`}</dd>
        <dt>{say.regression}</dt>
        <dd>
          <State sign={regression === "passed" ? "ok" : regression === "failed" ? "fail" : "warn"}>
            {regression === null ? say.notMeasured : say.regressions[regression]}
          </State>
        </dd>
        <dt>{say.critic}</dt>
        <dd>
          <State sign={critic === "approve" ? "ok" : critic === "reject" ? "fail" : "warn"}>
            {critic === null ? say.notMeasured : say.critics[critic]}
          </State>
        </dd>
        <dt>{say.cost}</dt>
        <dd>{usd(card.trial_cost_usd)}</dd>
        <dt>{say.saving}</dt>
        <dd>{usd(card.saving_30d_usd)}</dd>
      </dl>
      {lines === null ? (
        <State sign="warn">{`${why === null ? say.failed : say.why[why]} ${say.atComputer}`}</State>
      ) : (
        <>
          <h4>{say.lines}</h4>
          <pre className="details lines">
            {lines.map((line, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one version never move
              <span key={at} className={signOf(line)}>{`${exposedInText(line)}\n`}</span>
            ))}
          </pre>
        </>
      )}
    </>
  );
}
