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
              tokenizers={tokenizers.data?.items ?? null}
              hasFailed={{
                policies: policies.error !== null,
                tokenizers: tokenizers.error !== null,
              }}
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
                    <p>{words.context.methods[one.profile.count_method]}</p>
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
  hasFailed,
}: {
  view: ModelsView;
  /** Null until they are read. Then the page says so, and never shows a number that nobody gave. */
  policies: SitePolicies | null;
  tokenizers: readonly TokenizerReport[] | null;
  hasFailed: { readonly policies: boolean; readonly tokenizers: boolean };
}) {
  const words = useSettingsWords();
  const format = useFormat();
  const models = view.providers.flatMap((provider) => provider.models);
  const notYet = (failed: boolean) => (failed ? words.common.notRead : words.common.reading);
  if (models.length === 0) return <p className="text-secondary">{words.context.noModels}</p>;
  return (
    <ul className="space-y-3">
      {models.map((model) => {
        const rule = policies === null ? null : ruleOf(model.id, policies);
        const off = tokenizers?.find((one) => one.profile.model_id === model.id)?.profile
          .observed_drift_mape;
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
              <Fact name={words.context.shortenedAt}>
                {rule === null ? notYet(hasFailed.policies) : format.percent(rule.ratio)}
              </Fact>
              <Fact name={words.context.rule}>
                {rule === null ? notYet(hasFailed.policies) : words.context.rules[rule.from]}
              </Fact>
              <Fact name={words.context.exact}>
                {tokenizers === null
                  ? notYet(hasFailed.tokenizers)
                  : off === null || off === undefined
                    ? words.context.estimated
                    : off < 0.01
                      ? words.context.nearlyExact
                      : words.context.measured(format.percent(off))}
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
function ruleOf(modelId: string, policies: SitePolicies): { from: Rule; ratio: number } {
  const policy = policies.models.find((one) => one.model_id === modelId);
  const profile = (source: "owner" | "project" | "stored") =>
    policy?.profiles.find((one) => one.source === source);
  const learned = policy?.learned ?? null;
  const owner = profile("owner");
  if (owner !== undefined) return { from: "owner", ratio: owner.trigger_ratio };
  const project = profile("project");
  if (project !== undefined) return { from: "project", ratio: project.trigger_ratio };
  if (learned !== null && "sha256" in learned)
    return { from: "learned", ratio: learned.trigger_ratio };
  const stored = profile("stored");
  if (stored !== undefined) return { from: "stored", ratio: stored.trigger_ratio };
  return { from: "default", ratio: policies.default.trigger_ratio };
}
