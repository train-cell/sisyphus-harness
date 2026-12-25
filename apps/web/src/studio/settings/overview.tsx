/**
 * The overview of the settings (plan §14, H9): what is on, what waits, and what is missing. A switch changes the server, and it shows
 * the state the server has given back; "saved" is said only after the server has said so.
 */

import type { Capabilities } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useChange } from "../../api/change.ts";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Outcome } from "../../ui/consequence.tsx";
import { Switch } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Fact, Facts, LinkButton, Notice } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Switches = MethodResults["guards.killswitch_status"];
type AutoPromote = Switches["autopromote"];
type Away = MethodResults["kernel.away_mode_status"];
type NoteWaiting = { readonly note_id: string };

/**
 * The shape of the doctor's report as the server gives it (`SiteDoctor` in packages/bff/src/ports.ts). The wire module does not export
 * it yet, so this page names it here; the report of M7.5 says so.
 */
interface Doctor {
  readonly is_ready: boolean;
  readonly checks: readonly {
    readonly id: string;
    readonly name: string;
    readonly state: "ok" | "limited" | "missing";
    readonly says: string;
    readonly next?: string;
  }[];
}

export default function SettingsOverview(_: PageProps) {
  const words = useSettingsWords();
  const { project } = useSigned();
  const projectId = project?.id ?? null;
  return (
    <Page title={words.overview.title} about={words.overview.about}>
      <Part title={words.overview.on}>
        <Switches />
      </Part>
      <Part title={words.overview.away.title} about={words.overview.away.about}>
        <AwayState />
      </Part>
      <Part title={words.overview.waits}>
        <Waits projectId={projectId} />
      </Part>
      <Part title={words.overview.missing}>
        <Missing />
      </Part>
    </Page>
  );
}

function Switches() {
  const words = useSettingsWords();
  const found = useRead<Switches>("/killswitch");
  const promote = useRead<AutoPromote>("/autopromote");
  return (
    <Loaded found={found}>
      {(kill) => (
        <div className="space-y-6">
          <KillSwitch
            label={words.overview.evolution.label}
            about={words.overview.evolution.about}
            isOn={kill.evolution_enabled}
            other={kill}
            facts={words.overview.evolution}
            field="evolution_enabled"
          />
          <KillSwitch
            label={words.overview.growth.label}
            about={words.overview.growth.about}
            isOn={kill.growth_enabled}
            other={kill}
            facts={words.overview.growth}
            field="growth_enabled"
          />
          <Loaded found={promote}>
            {(auto) => <Promote isOn={auto.switched_on} facts={words.overview.promote} />}
          </Loaded>
        </div>
      )}
    </Loaded>
  );
}

/** One switch of the kill switch. The server's answer is the state shown: nothing is shown as saved before it has come. */
function KillSwitch({
  label,
  about,
  isOn,
  other,
  facts,
  field,
}: {
  label: string;
  about: string;
  isOn: boolean;
  other: Switches;
  facts: { defaultText: string; cost: string; back: string };
  field: "evolution_enabled" | "growth_enabled";
}) {
  const words = useSettingsWords();
  const change = useChange<{ evolution_enabled: boolean; growth_enabled: boolean }, Switches>({
    method: "PUT",
    path: "/killswitch",
    touches: ["/killswitch"],
  });
  const send = (next: boolean) =>
    void change.send({
      evolution_enabled: field === "evolution_enabled" ? next : other.evolution_enabled,
      growth_enabled: field === "growth_enabled" ? next : other.growth_enabled,
    });
  return (
    <div className="space-y-3">
      <Switch
        label={label}
        about={about}
        isOn={isOn}
        isBusy={change.state.at === "sending"}
        onChange={send}
      />
      <Facts>
        <Fact name={words.common.defaultLabel}>{facts.defaultText}</Fact>
        <Fact name={words.common.costLabel}>{facts.cost}</Fact>
        <Fact name={words.common.backLabel}>{facts.back}</Fact>
      </Facts>
      <Outcome state={change.state} done={words.common.saved} />
    </div>
  );
}

function Promote({
  isOn,
  facts,
}: {
  isOn: boolean;
  facts: { label: string; about: string; defaultText: string; cost: string; back: string };
}) {
  const words = useSettingsWords();
  const change = useChange<{ enabled: boolean }, AutoPromote>({
    method: "PUT",
    path: "/autopromote",
    touches: ["/autopromote", "/killswitch"],
  });
  return (
    <div className="space-y-3">
      <Switch
        label={facts.label}
        about={facts.about}
        isOn={isOn}
        isBusy={change.state.at === "sending"}
        onChange={(next) => void change.send({ enabled: next })}
      />
      <Facts>
        <Fact name={words.common.defaultLabel}>{facts.defaultText}</Fact>
        <Fact name={words.common.costLabel}>{facts.cost}</Fact>
        <Fact name={words.common.backLabel}>{facts.back}</Fact>
      </Facts>
      <Outcome state={change.state} done={words.common.saved} />
    </div>
  );
}

function AwayState() {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useRead<Away>("/away");
  return (
    <Loaded found={found}>
      {(away) => (
        <Facts>
          <Fact name={words.overview.away.title}>
            {away.is_on ? words.overview.away.on : words.overview.away.off}
          </Fact>
          {away.is_on && away.since_utc !== null && (
            <Fact name={words.overview.away.since}>{format.time(away.since_utc)}</Fact>
          )}
          {away.is_on && away.until_utc !== null && (
            <Fact name={words.overview.away.until}>{format.time(away.until_utc)}</Fact>
          )}
          {away.is_on && away.reason !== null && (
            <Fact name={words.overview.away.reason}>{exposed(away.reason)}</Fact>
          )}
          {away.ended !== null && (
            <Fact name={words.overview.away.endedBy}>{words.overview.away.ends[away.ended]}</Fact>
          )}
          <Fact name={words.overview.away.mayRun}>
            {away.may_run.length === 0 ? words.common.none : away.may_run.join(", ")}
          </Fact>
          <Fact name={words.overview.away.budget}>
            {away.max_cost_usd === null ? words.common.notSet : format.money(away.max_cost_usd)}
          </Fact>
        </Facts>
      )}
    </Loaded>
  );
}

function Waits({ projectId }: { projectId: string | null }) {
  const words = useSettingsWords();
  const waiting = useList<NoteWaiting>(
    projectId === null ? null : `/memory/probation?project_id=${encodeURIComponent(projectId)}`,
  );
  if (projectId === null) return <Notice tone="quiet" sign="dot" title={words.common.noProject} />;
  return (
    <Loaded found={waiting}>
      {(notes) =>
        notes.length === 0 ? (
          <p className="text-secondary">{words.overview.waitsNone}</p>
        ) : (
          <p>
            <LinkButton to="/learn/memory/inbox" isSmall>
              {words.overview.waitsLink(notes.length)}
            </LinkButton>
          </p>
        )
      }
    </Loaded>
  );
}

function Missing() {
  const words = useSettingsWords();
  const doctor = useRead<Doctor>("/doctor");
  const capabilities = useRead<Capabilities>("/capabilities");
  return (
    <div className="space-y-6">
      <Loaded found={doctor}>
        {(report) => (
          <div className="space-y-3">
            <p>{report.is_ready ? words.overview.ready : words.overview.notReady}</p>
            <ul className="space-y-2">
              {report.checks
                .filter((check) => check.state !== "ok")
                .map((check) => (
                  <li key={check.id} className="rounded-md border border-subtle p-3">
                    <p className="font-semibold">
                      {exposed(check.name)}:{" "}
                      {check.state === "missing"
                        ? words.overview.missingState
                        : words.overview.limited}
                    </p>
                    <p>{exposed(check.says)}</p>
                    {check.next !== undefined && (
                      <p className="text-secondary">{exposed(check.next)}</p>
                    )}
                  </li>
                ))}
            </ul>
          </div>
        )}
      </Loaded>
      <Loaded found={capabilities}>
        {(view) =>
          view.unavailable.length === 0 ? (
            <p className="text-secondary">{words.overview.missingNone}</p>
          ) : (
            <ul className="space-y-2">
              {view.unavailable.map((line) => (
                <li
                  key={`${line.method} ${line.path}`}
                  className="rounded-md border border-subtle p-3"
                >
                  <p className="font-semibold">{words.overview.unavailable(line.path)}</p>
                  <p>{exposed(line.reason)}</p>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </div>
  );
}
