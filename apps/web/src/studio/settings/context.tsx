/**
 * Context and tokenizer (plan §12, H9, §14): how much of the window of each model a conversation may use before it is shortened, and how
 * exact the count of tokens is. The page reads these numbers and changes nothing. Measuring the count again costs money and is not on the
 * server yet, so the page says so and offers no button for it.
 */
import type { ModelsView, SitePolicies } from "@harness/bff/wire";
import type { TokenizerReport } from "@harness/protocol";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Fact, Facts, Notice } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

/** The profile that the harness has for every model that it has not measured: its name is kept by the kernel. */
const ANY_MODEL = "any model";

type Tokenizers = { readonly items: readonly TokenizerReport[] };

export default function Context(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const policies = useRead<SitePolicies>("/context-policies");
  const models = useRead<ModelsView>("/providers");
  const tokenizers = useRead<Tokenizers>("/tokenizer/status");
  return (
    <Page title={words.context.title} about={words.context.about}>
      <Loaded found={policies}>
        {(all) => (
          <Part title={words.context.defaultTitle} about={words.context.defaultAbout}>
            <Facts>
              <Fact name={words.context.shortenedAt}>
                {format.percent(all.default.trigger_ratio)}
              </Fact>
              <Fact name={words.context.learned}>
                {words.context.tokens(format.number(all.default.procedural_allowance_tokens))}
              </Fact>
              <Fact name={words.context.order}>{words.context.orderText}</Fact>
            </Facts>
          </Part>
        )}
      </Loaded>
      <Loaded found={models}>
        {(view) => (
          <Part title={words.context.modelsTitle} about={words.context.modelsAbout}>
            <ModelList
              view={view}
              policies={policies.data ?? null}
              tokenizers={tokenizers.data?.items ?? []}
            />
          </Part>
        )}
      </Loaded>
      <Part title={words.context.tokenizerTitle} about={words.context.tokenizerAbout}>
        <Loaded found={tokenizers}>
          {(view) =>
            view.items.length === 0 ? (
              <p className="text-secondary">{words.context.tokenizerNone}</p>
            ) : (
              <ul className="space-y-2">
                {view.items.map((one) => (
                  <li key={one.profile.profile_id} className="rounded-md border border-subtle p-3">
                    <p className="font-semibold">
                      {one.profile.model_id === ANY_MODEL
                        ? words.context.anyModel
                        : exposed(one.profile.model_id)}
                    </p>
                    <p>{words.context.countedBy(exposed(one.profile.count_method))}</p>
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </Part>
      <Part title={words.context.measureTitle}>
        <Notice tone="quiet" sign="skip" title={words.context.measureAbout} />
      </Part>
    </Page>
  );
}

function ModelList({
  view,
  policies,
  tokenizers,
}: {
  view: ModelsView;
  policies: SitePolicies | null;
  tokenizers: readonly TokenizerReport[];
}) {
  const words = useSettingsWords();
  const format = useFormat();
  const models = view.providers.flatMap((provider) => provider.models);
  if (models.length === 0) return <p className="text-secondary">{words.context.noModels}</p>;
  return (
    <ul className="space-y-3">
      {models.map((model) => {
        const policy = policies?.models.find((one) => one.model_id === model.id);
        const measured = tokenizers.find((one) => one.profile.model_id === model.id);
        const { rule, ratio } = ruleOf(policy, policies);
        return (
          <li key={model.id} className="space-y-2 rounded-md border border-subtle p-3">
            <p className="font-semibold">{exposed(model.id)}</p>
            <Facts>
              <Fact name={words.context.window}>
                {model.context_window === null
                  ? words.common.notSet
                  : words.context.tokens(format.number(model.context_window))}
              </Fact>
              <Fact name={words.context.output}>
                {model.max_output_tokens === null
                  ? words.common.notSet
                  : words.context.tokens(format.number(model.max_output_tokens))}
              </Fact>
              <Fact name={words.context.shortenedAt}>{format.percent(ratio)}</Fact>
              <Fact name={words.context.rule}>{words.context.rules[rule]}</Fact>
              <Fact name={words.context.exact}>
                {measured?.profile.observed_drift_mape === null ||
                measured?.profile.observed_drift_mape === undefined
                  ? words.context.estimated
                  : words.context.measured(format.percent(measured.profile.observed_drift_mape))}
              </Fact>
            </Facts>
          </li>
        );
      })}
    </ul>
  );
}

type Rule = "owner" | "project" | "learned" | "stored" | "default";

/** The setting that counts for a model, in the order that the program gives: the owner, the project, what was learned, what is stored, the default. */
function ruleOf(
  policy: SitePolicies["models"][number] | undefined,
  policies: SitePolicies | null,
): { rule: Rule; ratio: number } {
  const profile = (source: "owner" | "project" | "stored") =>
    policy?.profiles.find((one) => one.source === source);
  const learned = policy?.learned ?? null;
  const owner = profile("owner");
  if (owner !== undefined) return { rule: "owner", ratio: owner.trigger_ratio };
  const project = profile("project");
  if (project !== undefined) return { rule: "project", ratio: project.trigger_ratio };
  if (learned !== null && "sha256" in learned)
    return { rule: "learned", ratio: learned.trigger_ratio };
  const stored = profile("stored");
  if (stored !== undefined) return { rule: "stored", ratio: stored.trigger_ratio };
  return { rule: "default", ratio: policies?.default.trigger_ratio ?? 0 };
}
