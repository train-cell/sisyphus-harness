/**
 * Models and keys (plan §14, H9, Appendix J2): the models the harness may call, the one it uses by default, and the keys. A key is written
 * and never shown again: the page only says that one exists. Beside each model stands its profile, which a measurement wrote, with its proof
 * and its age; a model without one says "not measured yet", and the page names the command that measures it.
 */

import type { KeyView, ModelsView, ProviderView } from "@harness/bff/wire";
import type { ContractTypes } from "@harness/protocol";
import { useEffect, useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { ApiFailed } from "../../api/client.ts";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Choice, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, LinkButton, Notice } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposedName, plain } from "../../ui/text.ts";
import { useEveryPage } from "./every-page.ts";
import { useSettingsWords } from "./words.ts";

interface Written {
  readonly expected_revision: string | null;
  readonly default: string;
  readonly providers: readonly {
    readonly id: string;
    readonly dialect: "openai" | "openai-responses" | "anthropic";
    readonly base_url: string;
    readonly secret: string | null;
    readonly models: readonly {
      readonly id: string;
      readonly context_window: number | null;
      readonly max_output_tokens: number | null;
    }[];
  }[];
}
type Profile = ContractTypes["ModelProfile"];

/** As the server has it. The field takes one sign more, so a longer key is refused there, and never written with its end cut off. */
const LONGEST_KEY = 8_192;

export default function ModelsAndKeys(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<ModelsView>("/providers");
  return (
    <Page title={words.models.title} about={words.models.about}>
      <Loaded found={found}>
        {(view) =>
          view.providers.length === 0 ? (
            <Empty sign="dot" title={words.models.noProviders}>
              <p>{words.models.noProvidersAbout}</p>
              <LinkButton to="/learn/first">{words.models.search}</LinkButton>
            </Empty>
          ) : (
            <div className="space-y-6">
              <Part title={words.models.models}>
                <Models view={view} />
              </Part>
              <Part title={words.models.defaultChoose} about={words.models.defaultAbout}>
                <DefaultChoice view={view} />
              </Part>
              <Part title={words.models.keys}>
                <div className="space-y-6">
                  {view.providers.map((provider) => (
                    <KeysOf key={provider.id} provider={provider} />
                  ))}
                </div>
              </Part>
            </div>
          )
        }
      </Loaded>
    </Page>
  );
}

const RANK = { retired: 0, unverified: 1, verified: 2 } as const;

/** A model can have more than one profile, one for each version of it. The page shows a verified one first, and then the newest. */
const isBetter = (one: Profile, other: Profile): boolean =>
  RANK[one.status] === RANK[other.status]
    ? one.updated_at > other.updated_at
    : RANK[one.status] > RANK[other.status];

/** The models with their profiles. */
function Models({ view }: { view: ModelsView }) {
  const words = useSettingsWords();
  const format = useFormat();
  const { command } = useSigned();
  // A profile may be on any page of the list, so every page is read before the page says that a model has none.
  const profiles = useEveryPage<Profile>("/profiles");
  const byModel = new Map<string, Profile>();
  for (const profile of profiles.data ?? []) {
    const before = byModel.get(profile.model_id);
    if (before === undefined || isBetter(profile, before)) byModel.set(profile.model_id, profile);
  }
  const without = profiles.isWhole
    ? words.common.notMeasured
    : profiles.error === null
      ? words.common.reading
      : words.common.notRead;
  const rows = view.providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model, profile: byModel.get(model.id) })),
  );
  const stateOf = (status: Profile["status"]) =>
    status === "verified"
      ? words.profiles.verified
      : status === "retired"
        ? words.profiles.retired
        : words.profiles.unverified;
  return (
    <div className="space-y-6">
      <Table
        caption={words.models.table}
        keyOf={(row) => `${row.provider.id}/${row.model.id}`}
        rows={rows}
        columns={[
          {
            name: words.models.model,
            show: (row) => (
              <div className="min-w-40">
                <code className="break-all">{exposedName(row.model.id)}</code>
                <SecondNames names={namesOf(view, `${row.provider.id}/${row.model.id}`)} />
              </div>
            ),
          },
          { name: words.models.provider, show: (row) => exposedName(row.provider.id) },
          {
            name: words.models.context,
            isNumber: true,
            show: (row) =>
              row.model.context_window === null
                ? words.common.notSet
                : format.number(row.model.context_window),
          },
          {
            name: words.models.maxOut,
            isNumber: true,
            show: (row) =>
              row.model.max_output_tokens === null
                ? words.common.notSet
                : format.number(row.model.max_output_tokens),
          },
          {
            name: words.models.picture,
            isNumber: true,
            show: (row) =>
              row.model.most_tokens_per_picture === null
                ? words.models.noPictures
                : format.number(row.model.most_tokens_per_picture),
          },
          {
            name: words.models.efforts,
            // The words are those of the command line and of the provider.
            show: (row) => row.model.efforts?.join(", ") ?? words.models.noEffort,
          },
          {
            name: words.models.priced,
            show: (row) => (row.model.priced ? words.models.yes : words.models.no),
          },
          {
            name: words.models.profile,
            show: (row) => (row.profile === undefined ? without : stateOf(row.profile.status)),
          },
          {
            name: words.models.evidence,
            show: (row) =>
              row.profile === undefined
                ? without
                : row.profile.evidence_run_id === undefined
                  ? words.profiles.noEvidence
                  : `${exposedName(row.profile.evidence_run_id)} · ${format.time(row.profile.updated_at)}`,
          },
        ]}
      />
      <Notice tone="quiet" sign="dot" title={words.models.profileNote} />
      <CommandLine>{`${command} bench model ${view.default ?? "PROVIDER/MODEL"}`}</CommandLine>
      {view.aliases_problem !== null && (
        <Notice tone="warn" sign="warn" title={words.models.namesBroken}>
          <p>{plain(view.aliases_problem)}</p>
        </Notice>
      )}
      {view.aliases
        .filter(({ is_gone }) => is_gone)
        .map(({ name, model }) => (
          <Notice
            key={name}
            tone="warn"
            sign="ask"
            title={words.models.nameWaits(exposedName(name), exposedName(model))}
          />
        ))}
      <p>{words.models.namesAbout}</p>
      <CommandLine>{`${command} models alias <name> <provider/model>`}</CommandLine>
    </div>
  );
}

const namesOf = ({ aliases }: ModelsView, model: string): readonly string[] =>
  aliases.filter((one) => one.model === model).map(({ name }) => name);

function SecondNames({ names }: { names: readonly string[] }) {
  const words = useSettingsWords();
  if (names.length === 0) return null;
  return (
    <span className="block text-sm text-secondary">
      {words.models.alsoCalled(names.map(exposedName).join(", "))}
    </span>
  );
}

/** The default model. A change is shown only after the server has saved it; a file that another window changed meanwhile is shown as it is. */
function DefaultChoice({ view }: { view: ModelsView }) {
  const words = useSettingsWords();
  // With its provider, as the models file names it: two providers can have a model with the same name.
  const models = view.providers.flatMap((provider) =>
    provider.models.map((model): [string, string] => {
      const name = `${provider.id}/${model.id}`;
      return [name, exposedName(name)];
    }),
  );
  const [choice, setChoice] = useState(view.default ?? models[0]?.[0] ?? "");
  // When the file is read again (its revision moves), the choice starts from what is saved now. The outcome of a change stays as it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice follows the revision of the file, not the object that carries it
  useEffect(() => setChoice(view.default ?? models[0]?.[0] ?? ""), [view.revision]);
  const change = useChange<Written, ModelsView>({
    method: "PUT",
    path: "/providers",
    touches: ["/providers", "/profiles"],
  });
  const body: Written = {
    expected_revision: view.revision,
    default: choice,
    providers: view.providers.map((provider) => ({
      id: provider.id,
      dialect: provider.dialect,
      base_url: provider.base_url,
      secret: provider.key?.name ?? null,
      models: provider.models.map((model) => ({
        id: model.id,
        context_window: model.context_window,
        max_output_tokens: model.max_output_tokens,
      })),
    })),
  };
  if (models.length === 0) return <p className="text-secondary">{words.models.noModels}</p>;
  return (
    <div className="space-y-3">
      <p>
        {view.default === null
          ? words.models.noDefault
          : words.models.defaultNow(exposedName(view.default))}
      </p>
      <Choice
        label={words.models.defaultNew}
        value={choice}
        options={models}
        onChange={setChoice}
      />
      <ConsequenceButton
        change={change}
        body={body}
        title={words.models.makeDefault}
        about={words.models.makeDefaultAbout(exposedName(choice))}
        yes={words.models.makeDefault}
        done={words.common.saved}
      >
        {words.models.makeDefault}
      </ConsequenceButton>
      <Changed state={change.state} />
    </div>
  );
}

/** The keys of a provider in the order in which they are used. */
function KeysOf({ provider }: { provider: ProviderView }) {
  const words = useSettingsWords();
  if (provider.key === null) {
    return (
      <p className="text-secondary">
        {exposedName(provider.id)}: {words.models.noKeyName}
      </p>
    );
  }
  const isOne = provider.more_keys.length === 0;
  const all = [provider.key, ...provider.more_keys];
  return (
    <div className="space-y-6">
      {!isOne && (
        <p className="text-secondary">
          {words.models.severalKeys(exposedName(provider.id), provider.more_keys.length + 1)}
        </p>
      )}
      {all.map((one) => (
        <KeyOf
          key={one.name}
          providerId={provider.id}
          stored={one}
          hasOther={all.some((other) => other !== one && other.is_set)}
        />
      ))}
    </div>
  );
}

/** One key. The value is written and cleared at once; the page keeps no copy of it. */
function KeyOf({
  providerId,
  stored,
  hasOther,
}: {
  providerId: string;
  stored: KeyView;
  /** Another key of this provider is stored, so its runs go on without this one. */
  hasOther: boolean;
}) {
  const words = useSettingsWords();
  const { name } = stored;
  const [value, setValue] = useState("");
  const write = useChange<{ name: string; value: string }, unknown>({
    method: "POST",
    path: "/secrets",
    touches: ["/providers"],
    onDone: () => setValue(""),
  });
  const drop = useChange<Record<string, never>, unknown>({
    method: "DELETE",
    path: `/secrets/${encodeURIComponent(name)}`,
    touches: ["/providers"],
  });
  const label = `${exposedName(providerId)} · ${exposedName(name)}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset brings a frame and a legend of its own
    <div role="group" aria-label={label} className="space-y-3">
      <p className="font-semibold">
        {label}: {stored.is_set ? words.models.keySet : words.models.keyUnset}
      </p>
      <TextField
        label={words.models.keyValue}
        hint={words.models.keyValueHint}
        value={value}
        onChange={setValue}
        isSecret
        most={LONGEST_KEY + 1}
      />
      <Button
        isBusy={write.state.at === "sending"}
        onClick={() => value !== "" && void write.send({ name, value })}
      >
        {words.models.keyWrite}
      </Button>
      <Outcome state={write.state} done={words.models.keyWritten} />
      {stored.is_set && (
        <ConsequenceButton
          change={drop}
          body={{}}
          title={words.models.keyRemove}
          about={hasOther ? words.models.keyRemoveOne : words.models.keyRemoveAbout}
          yes={words.models.keyRemove}
        >
          {words.models.keyRemove}
        </ConsequenceButton>
      )}
      {/* Outside the button, which goes once the key is gone, so that "Removed" stays said. */}
      <Outcome state={drop.state} done={words.models.keyRemoved} />
    </div>
  );
}

/** A write that another window has changed meanwhile says so, and the page has read the file again. */
function Changed({ state }: { state: Sent<unknown> }) {
  const words = useSettingsWords();
  if (state.at !== "refused") return null;
  const stale = state.error instanceof ApiFailed && state.error.code === "ERR_STALE_BASE";
  return (
    <Notice
      role="alert"
      tone="warn"
      sign="ask"
      title={stale ? words.common.changed : words.common.refused}
    />
  );
}
