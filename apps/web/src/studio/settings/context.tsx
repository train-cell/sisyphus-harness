/**
 * Context and tokenizer (plan §12, H9, §14): how much of the window of each model a conversation may use before it is shortened, and how
 * exact the count of tokens is. The page changes nothing. A press compares the count of each model with what its provider has said about the
 * requests until now, as `models tokens` does it in the terminal: no provider is asked, and it costs nothing.
 */
import type { ModelsView, SitePolicies } from "@harness/bff/wire";
import type { TokenizerDrift, TokenizerReport } from "@harness/protocol";
import { useEffect, useRef, useState } from "react";
import type { Sent } from "../../api/change.ts";
import { change } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { useOver, useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, Fact, Facts } from "../../ui/parts.tsx";
import { exposed, quoted } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

/** The profile that the harness has for every model that it has not measured: its name is kept by the kernel. */
const ANY_MODEL = "any model";
/** The switch that lets a run count with what was learned (`packages/context/src/flags.ts`). */
const LEARNED_COUNT = "tokenizer.calibrated";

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
      <Loaded found={models}>
        {(view) => {
          const names = view.providers.flatMap(({ id, models: own }) =>
            own.map((model) => ({ provider_id: id, model_id: model.id })),
          );
          return names.length === 0 ? null : <Measuring names={names} />;
        }}
      </Loaded>
    </Page>
  );
}

type Name = Pick<TokenizerDrift, "provider_id" | "model_id">;

/** One model after the other, as the terminal does it. What was measured before a refusal stays on the page. */
function Measuring({ names }: { names: readonly Name[] }) {
  const { context } = useSettingsWords();
  const format = useFormat();
  const [state, setState] = useState<Sent<number>>({ at: "open" });
  const [told, setTold] = useState<readonly TokenizerDrift[]>([]);
  const [failure, setFailure] = useState<unknown>(null);
  useOver(failure);
  const going = useRef<AbortController | null>(null);
  useEffect(() => () => going.current?.abort(), []);

  const measure = async () => {
    const own = new AbortController();
    going.current = own;
    const { signal } = own;
    setTold([]);
    setState({ at: "sending" });
    try {
      for (const name of names) {
        const one = await change<TokenizerDrift>("POST", "/tokenizer/calibrate", name, { signal });
        setTold((before) => [...before, one]);
      }
      setState({ at: "done", answer: names.length });
    } catch (error) {
      // The person has left the page.
      if (signal.aborted) return;
      setFailure(error);
      setState({ at: "refused", error });
    }
  };
  const next = names[told.length];
  return (
    <Part title={context.measureTitle} about={context.measureAbout}>
      <Button isBusy={state.at === "sending"} onClick={() => void measure()}>
        {context.measure}
      </Button>
      <p role="status" className="text-secondary empty:hidden">
        {state.at === "sending" &&
          next !== undefined &&
          context.measuring(
            format.number(told.length + 1),
            format.number(names.length),
            exposed(next.model_id),
          )}
      </p>
      <Outcome state={state} done={context.measureDone} />
      {told.length > 0 && (
        <ul aria-label={context.measureList} className="space-y-3">
          {told.map((one) => (
            <Told key={`${one.provider_id}/${one.model_id}`} one={one} />
          ))}
        </ul>
      )}
    </Part>
  );
}

/** What was learned about the count of one model, in the words of `models tokens`. */
function Told({ one }: { one: TokenizerDrift }) {
  const { context } = useSettingsWords();
  const { drift } = context;
  const format = useFormat();
  const { command } = useSigned();
  const { error_before_pct: before, error_after_pct: after, margin_pct: margin, why, worth } = one;
  // A correction can be off by less than one percent, so these have a tenth more than the others.
  const percent = (value: number) => `${format.number(Math.round(value * 10) / 10)}%`;
  const requests = drift.requests(format.number(one.pairs));
  return (
    <li className="space-y-2 rounded-md border border-subtle p-3">
      <p className="font-semibold">{exposed(`${one.provider_id}/${one.model_id}`)}</p>
      <Facts>
        <Fact name={drift.counted}>
          {why === "exact"
            ? drift.exactly
            : one.in_use
              ? drift.fromPairs
              : before === null
                ? drift.fromLetters
                : drift.fromLettersWrong(percent(before))}
        </Fact>
        <Fact name={drift.learned}>
          {after === null || margin === null
            ? requests
            : `${requests} ${drift.wouldBe(percent(after), percent(margin))}`}
        </Fact>
        <Fact name={drift.use}>{why === null ? drift.yes : drift.why[why]}</Fact>
        {why !== "exact" && (
          <Fact name={drift.worth}>
            {one.worth_it === 0
              ? drift.never
              : `${drift.times(one.worth_it)} ${drift.parts(
                  format.number(worth.near_full),
                  format.number(worth.refused),
                  format.number(worth.too_early),
                )}`}
          </Fact>
        )}
      </Facts>
      {why === "switched_off" && one.is_ready && (
        <div className="space-y-2">
          <p>{drift.switchOn}</p>
          <CommandLine>
            {`${command} flags set ${LEARNED_COUNT} on --model ${quoted(one.model_id)}`}
          </CommandLine>
        </div>
      )}
    </li>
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
