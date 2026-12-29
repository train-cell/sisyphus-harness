/**
 * The overview of the settings (plan §14, H9): what is on, what waits, and what is missing. A switch changes the server, and it shows
 * the state the server has given back; "saved" is said only after the server has said so.
 */

import type { Capabilities, SiteDoctor } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useChange } from "../../api/change.ts";
import { useList, useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Switch } from "../../ui/fields.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, LinkButton, Notice } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { type AutoPromote, AutoSwitch, answerOf, SwitchSaid } from "../learn/auto-switch.tsx";
import { FindingLine } from "./finding.tsx";
import { useSettingsWords } from "./words.ts";

type Switches = MethodResults["guards.killswitch_status"];
type Away = MethodResults["kernel.away_mode_status"];
type NoteWaiting = { readonly note_id: string };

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
            isOld={found.isError}
            facts={words.overview.evolution}
            field="evolution_enabled"
          />
          <KillSwitch
            label={words.overview.growth.label}
            about={words.overview.growth.about}
            isOn={kill.growth_enabled}
            isOld={found.isError}
            facts={words.overview.growth}
            field="growth_enabled"
          />
          <Loaded found={promote}>
            {(auto) => <Promote state={auto} isOld={promote.isError} />}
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
  isOld,
  facts,
  field,
}: {
  label: string;
  about: string;
  isOn: boolean;
  /** The page could not read it again. */
  isOld: boolean;
  facts: { defaultText: string; cost: string; back: string };
  field: "evolution_enabled" | "growth_enabled";
}) {
  const words = useSettingsWords();
  const change = useChange<{ readonly [name in typeof field]?: boolean }, Switches>({
    method: "PUT",
    path: "/killswitch",
    touches: ["/killswitch"],
  });
  return (
    <div className="space-y-3">
      <Switch
        label={label}
        about={about}
        isOn={isOn}
        isBusy={change.state.at === "sending"}
        // Only this switch: the page may have an old answer about the other one, and must not turn it back.
        onChange={(next) => void change.send({ [field]: next })}
      />
      <Facts>
        <Fact name={words.common.defaultLabel}>{facts.defaultText}</Fact>
        <Fact name={words.common.costLabel}>{facts.cost}</Fact>
        <Fact name={words.common.backLabel}>{facts.back}</Fact>
      </Facts>
      <SwitchSaid
        state={answerOf(change.state, (answer) => answer[field])}
        isOn={isOn}
        isOld={isOld}
        done={words.common.saved}
      />
    </div>
  );
}

/** The same switch as under "Safety and limits", with the same words to type: there is no short way around them. */
function Promote({ state, isOld }: { state: AutoPromote; isOld: boolean }) {
  const words = useSettingsWords();
  const facts = words.overview.promote;
  return (
    <div className="space-y-3">
      <div>
        <h3 className="font-medium">{facts.label}</h3>
        <p className="text-secondary">{facts.about}</p>
      </div>
      <AutoSwitch state={state} isOld={isOld} />
      <Facts>
        <Fact name={words.common.defaultLabel}>{facts.defaultText}</Fact>
        <Fact name={words.common.costLabel}>{facts.cost}</Fact>
        <Fact name={words.common.backLabel}>{facts.back}</Fact>
      </Facts>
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
          {away.is_on && (
            <>
              <Fact name={words.overview.away.mayRun}>
                {away.may_run.length === 0
                  ? words.overview.away.nothing
                  : away.may_run.map((one) => words.overview.away.works[one] ?? one).join(", ")}
              </Fact>
              <Fact name={words.overview.away.budget}>
                {away.max_cost_usd === null
                  ? words.overview.away.noBudget
                  : format.money(away.max_cost_usd)}
              </Fact>
            </>
          )}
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
              {words.overview.waitsLink(notes.length, waiting.isMore)}
            </LinkButton>
          </p>
        )
      }
    </Loaded>
  );
}

function Missing() {
  const words = useSettingsWords();
  const { command } = useSigned();
  const doctor = useRead<SiteDoctor>("/doctor");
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
                  <FindingLine key={check.id} check={check} />
                ))}
            </ul>
            <LinkButton to="/settings/diagnosis" isSmall>
              {words.overview.details}
            </LinkButton>
          </div>
        )}
      </Loaded>
      <Loaded found={capabilities}>
        {(view) =>
          view.unavailable.length === 0 ? (
            <p className="text-secondary">{words.overview.missingNone}</p>
          ) : (
            <ul className="space-y-2">
              {/* Several addresses of the server can be missing for one reason, and to a person that is one thing. */}
              {[...new Set(view.unavailable.map(({ reason }) => reason))].map((reason) => {
                const isPairing = view.unavailable.some(
                  (line) => line.reason === reason && line.path.includes("/devices/pair"),
                );
                return (
                  <li key={reason} className="space-y-2 rounded-md border border-subtle p-3">
                    <p className="font-semibold">
                      {words.overview.unavailable(
                        isPairing ? words.overview.pairing : words.overview.other,
                      )}
                    </p>
                    {isPairing ? (
                      <>
                        <p>{words.overview.noPairing}</p>
                        <CommandLine>
                          {`${command} web --home-lan ADDRESS --cert FILE --key FILE`}
                        </CommandLine>
                      </>
                    ) : (
                      <p lang="en">{exposed(reason)}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        }
      </Loaded>
    </div>
  );
}
