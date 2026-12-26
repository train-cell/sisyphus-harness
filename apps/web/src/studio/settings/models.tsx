/**
 * Models and keys (plan §14, H9, Appendix J2): the models the harness may call, the one it uses by default, and the keys. A key is written
 * and never shown again: the page only says that one exists. Each level comes from the profile that a measure wrote, with its evidence and
 * its age; a model without a profile says "not measured yet" and names the command that measures it.
 */
import type { ContractTypes } from "@harness/protocol";
import { useState } from "react";
import { type Sent, useChange } from "../../api/change.ts";
import { ApiFailed } from "../../api/client.ts";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton, Outcome } from "../../ui/consequence.tsx";
import { Choice, TextField } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, CommandLine, Notice } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

/**
 * The models file as the server gives it (`SiteModels` in packages/bff/src/ports.ts). The wire module does not export it yet, so this
 * page names it here; the report of M7.5 says so.
 */
interface ModelView {
  readonly id: string;
  readonly context_window: number | null;
  readonly max_output_tokens: number | null;
  readonly priced: boolean;
}
interface ProviderView {
  readonly id: string;
  readonly dialect: "openai" | "anthropic";
  readonly base_url: string;
  readonly key: { readonly name: string; readonly is_set: boolean } | null;
  readonly models: readonly ModelView[];
}
interface ModelsView {
  readonly revision: string | null;
  readonly default: string | null;
  readonly providers: readonly ProviderView[];
}
interface Written {
  readonly expected_revision: string | null;
  readonly default: string;
  readonly providers: readonly {
    readonly id: string;
    readonly dialect: "openai" | "anthropic";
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
                    <KeyOf key={provider.id} provider={provider} />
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

/** The models with their level, read from the profiles that a measure has written. */
function Models({ view }: { view: ModelsView }) {
  const words = useSettingsWords();
  const format = useFormat();
  const { command } = useSigned();
  const profiles = useList<Profile>("/profiles");
  const byModel = new Map<string, Profile>();
  for (const profile of profiles.data ?? []) byModel.set(profile.model_id, profile);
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
            show: (row) => <code className="break-all">{exposedName(row.model.id)}</code>,
          },
          { name: words.models.provider, show: (row) => exposedName(row.provider.id) },
          {
            name: words.models.context,
            isNumber: true,
            show: (row) =>
              row.model.context_window === null
                ? words.common.notSet
                : String(row.model.context_window),
          },
          {
            name: words.models.maxOut,
            isNumber: true,
            show: (row) =>
              row.model.max_output_tokens === null
                ? words.common.notSet
                : String(row.model.max_output_tokens),
          },
          {
            name: words.models.priced,
            show: (row) => (row.model.priced ? words.models.yes : words.models.no),
          },
          {
            name: words.models.level,
            show: (row) =>
              row.profile === undefined ? words.common.notMeasured : stateOf(row.profile.status),
          },
          {
            name: words.models.evidence,
            show: (row) =>
              row.profile === undefined
                ? words.common.notMeasured
                : row.profile.evidence_run_id === undefined
                  ? words.profiles.noEvidence
                  : `${exposedName(row.profile.evidence_run_id)} · ${format.time(row.profile.updated_at)}`,
          },
        ]}
      />
      <Notice tone="quiet" sign="dot" title={words.models.levelNote} />
      <CommandLine>{`${command} bench model <model>`}</CommandLine>
    </div>
  );
}

/** The default model. A change is shown only after the server has saved it; a file that another window changed meanwhile is shown as it is. */
function DefaultChoice({ view }: { view: ModelsView }) {
  const words = useSettingsWords();
  // The server names a model as "provider/model" (the models file's default); the page shows the bare model id.
  const models = view.providers.flatMap((provider) =>
    provider.models.map((model): [string, string] => [`${provider.id}/${model.id}`, model.id]),
  );
  const [choice, setChoice] = useState(view.default ?? models[0]?.[0] ?? "");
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
  return (
    <div className="space-y-3">
      <Choice
        label={words.models.defaultChoose}
        value={choice}
        options={models}
        onChange={setChoice}
      />
      <ConsequenceButton
        change={change}
        body={body}
        title={words.models.makeDefault}
        about={words.models.makeDefaultAbout(choice)}
        yes={words.models.makeDefault}
        done={words.common.saved}
      >
        {words.models.makeDefault}
      </ConsequenceButton>
      <Changed state={change.state} />
    </div>
  );
}

/** One key of a provider. The value is written and cleared at once; the page keeps no copy of it. */
function KeyOf({ provider }: { provider: ProviderView }) {
  const words = useSettingsWords();
  const [value, setValue] = useState("");
  const write = useChange<{ name: string; value: string }, unknown>({
    method: "POST",
    path: "/secrets",
    touches: ["/providers"],
    onDone: () => setValue(""),
  });
  const drop = useChange<Record<string, never>, unknown>({
    method: "DELETE",
    path: `/secrets/${encodeURIComponent(provider.key?.name ?? "")}`,
    touches: ["/providers"],
  });
  if (provider.key === null) {
    return (
      <p className="text-secondary">
        {exposedName(provider.id)}: {words.models.noKeyName}
      </p>
    );
  }
  const name = provider.key.name;
  return (
    <div className="space-y-3">
      <p className="font-semibold">
        {exposedName(provider.id)} · {exposedName(name)}:{" "}
        {provider.key.is_set ? words.models.keySet : words.models.keyUnset}
      </p>
      <TextField
        label={words.models.keyValue}
        hint={words.models.keyValueHint}
        value={value}
        onChange={setValue}
        isSecret
        most={512}
      />
      <Button
        isBusy={write.state.at === "sending"}
        onClick={() => value !== "" && void write.send({ name, value })}
      >
        {words.models.keyWrite}
      </Button>
      <Outcome state={write.state} done={words.models.keyWritten} />
      {provider.key.is_set && (
        <ConsequenceButton
          change={drop}
          body={{}}
          title={words.models.keyRemove}
          about={words.models.keyRemoveAbout}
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
