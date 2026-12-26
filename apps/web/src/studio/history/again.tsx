/**
 * A new run with the same goal (plan H13 "rerun"). The window before it says what the new run takes over from the first one and what it does
 * not, what the first one cost, and that nobody knows whether a model answers the same.
 */
import { type Begun, RUN_MODES, type Run, type RunCosts, type RunMode } from "@harness/bff/wire";
import { useChange } from "../../api/change.ts";
import { LONG_MS } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { exposedName, oneLine } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { useActionWords } from "./action-words.ts";
import { Card } from "./actions.tsx";
import { NewRun } from "./fork.tsx";
import { costsPath } from "./receipt.tsx";
import { modelOf, type RunEvent } from "./turn.ts";

interface Wish {
  readonly goal: string;
  readonly mode: RunMode;
  readonly local_only: boolean;
}

const isRunMode = (mode: string): mode is RunMode =>
  (RUN_MODES as readonly string[]).includes(mode);

/** Nothing is known of the tokens of these requests. Without a request nothing is known either. */
const isUnknown = ({ requests, tokens }: RunCosts["shares"]["work"]): boolean =>
  requests === 0 || tokens === null;

export function Again({
  run: { run_id, contract, receipt },
  hasTalkBefore,
  hasEffects,
  events,
}: {
  run: Run;
  hasTalkBefore: boolean;
  hasEffects: boolean;
  events: readonly RunEvent[];
}) {
  const { again: words } = useActionWords();
  const common = useWords();
  const format = useFormat();
  const { project } = useSigned();
  const { goal, mode, privacy, editable_scope } = contract;
  const change = useChange<Wish, Begun>({
    ...{ method: "POST", path: "/runs", touches: ["/runs"], within: LONG_MS },
  });
  const { state } = change;
  const costs = useRead<RunCosts>(costsPath(run_id)).data;
  const card = { sign: "again", title: words.title, about: words.about } as const;

  // What this page cannot begin is said, and no button is shown for it.
  const why = !isRunMode(mode)
    ? words.noMode
    : project === null
      ? words.nowhere
      : project.id !== contract.project.project_id
        ? words.elsewhere(oneLine(project.name, 80))
        : null;
  if (why !== null || !isRunMode(mode))
    return (
      <Card {...card}>
        <p>{why}</p>
      </Card>
    );

  const model = modelOf(events);
  const isHeld = !editable_scope.every((place) => place === "." || place === "./");
  // The numbers of the receipt above, so the page never has two for the same thing.
  const parts = costs === undefined ? [] : [...Object.values(costs.shares), costs.repeated];
  const known = parts.flatMap(({ tokens }) => tokens ?? []);
  const used = format.number(known.reduce((sum, one) => sum + one, 0));
  const isLeast =
    costs?.is_cut === true ||
    Object.values(costs?.shares ?? {}).some(({ unmeasured }) => unmeasured > 0);
  return (
    <Card {...card}>
      <ConsequenceButton
        change={change}
        body={{ goal, mode, local_only: privacy.local_only }}
        look="main"
        title={words.question}
        yes={words.yes}
        about={
          <>
            <p className="wrap-anywhere text-primary">{oneLine(goal, 300)}</p>
            <p>{words.mode(...common.modes[mode])}</p>
            <p>{words.takesOver}</p>
            <p>{words.leaves}</p>
            {isHeld && (
              <p className="wrap-anywhere">
                {words.places(oneLine(editable_scope.map(exposedName).join(", "), 300))}
              </p>
            )}
            {hasTalkBefore && <p>{words.talk}</p>}
            <p>{model === null ? words.noModel : words.model(oneLine(model, 200))}</p>
            {privacy.local_only && <p>{words.stays}</p>}
            <p>
              {words.costs}{" "}
              {receipt !== undefined &&
                `${words.took(format.duration(Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc)))} `}
              {costs === undefined || Object.values(costs.shares).every(isUnknown)
                ? words.notMeasured
                : isLeast
                  ? words.tokensLeast(used)
                  : words.tokens(used)}
            </p>
            {hasEffects && <p>{words.outside}</p>}
          </>
        }
        done={words.done}
      >
        {words.button}
      </ConsequenceButton>
      {state.at === "done" && (
        <p className="mt-2">
          <NewRun runId={state.answer.run_id} label={words.open} />
        </p>
      )}
    </Card>
  );
}
