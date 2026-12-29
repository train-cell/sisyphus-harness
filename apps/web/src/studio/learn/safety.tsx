/**
 * What the harness may do to itself, and who stops it (plan §14, Appendix J3 and J4, H13 "Trust"): the sealed core, the switches, the level of
 * each model with its evidence, the brake, and the way back to the last good state. Each button says first what will be different after it.
 */
import type { SiteModelLevel } from "@harness/bff/wire";
import { shortChange } from "@harness/cli/history/about";
import type { MethodResults } from "@harness/protocol";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { changePath, linkTo } from "../../ui/address.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Part } from "../../ui/page.tsx";
import { Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposed } from "../../ui/text.ts";
import { AutoSwitch, answerOf, type Switches, SwitchSaid } from "./auto-switch.tsx";
import { useChangeWords } from "./change-words.ts";
import { LearnPage } from "./head.tsx";
import { useKept } from "./kept.ts";
import { useLearnWords } from "./words.ts";

type Brake = MethodResults["ability.brake"];
type LastGood = MethodResults["store.last_good"];
type RestoreDone = MethodResults["store.restore_good"];
type Computer = MethodResults["ability.hardware"];

const LOOK_AGAIN_MS = 10_000;
/** The kernel says this of a file that nobody has written yet. That is a plain "off". */
const NEVER_WRITTEN = "missing";
/** Moving back many parts takes its time. */
const WITHIN_MS = 120_000;

export default function Safety(_: PageProps) {
  const words = useLearnWords().safety;
  const switches = useRead<Switches>("/killswitch", { every: LOOK_AGAIN_MS });
  const brake = useRead<Brake>("/brake", { every: LOOK_AGAIN_MS });
  return (
    <LearnPage path="/learn/safety" about={words.about}>
      <Part title={words.seal.title} about={words.seal.about}>
        <Loaded found={switches}>{(all) => <Seal all={all} />}</Loaded>
      </Part>
      <Part title={words.kill.title} about={words.kill.about}>
        <Loaded found={switches}>
          {(all) => (
            <div className="space-y-6">
              {all.fault !== null && all.fault !== NEVER_WRITTEN && (
                <Notice tone="warn" sign="warn" title={words.kill.broken}>
                  <p>{words.kill.brokenAbout}</p>
                </Notice>
              )}
              {(["evolution_enabled", "growth_enabled"] as const).map((field) => (
                <KillSwitch key={field} field={field} isOn={all[field]} isOld={switches.isError} />
              ))}
            </div>
          )}
        </Loaded>
      </Part>
      <Part title={words.auto.title} about={words.auto.about}>
        <Loaded found={switches}>
          {(all) => <AutoSwitch state={all.autopromote} isOld={switches.isError} />}
        </Loaded>
      </Part>
      <Part title={words.computer.title} about={words.computer.about}>
        <ThisComputer />
      </Part>
      <Part title={words.levels.title} about={words.levels.about}>
        <Levels />
      </Part>
      <Part title={words.brake.title} about={words.brake.about}>
        <Loaded found={brake}>{(all) => <Brakes brake={all} />}</Loaded>
      </Part>
      <Part title={words.back.title} about={words.back.about}>
        <WayBack />
      </Part>
    </LearnPage>
  );
}

/** Whether the files that only the person may change are the ones that the person has sealed. */
function Seal({ all: { autopromote } }: { all: Switches }) {
  const words = useLearnWords().safety.seal;
  const { unsealed } = autopromote;
  return unsealed === null ? (
    <State sign="check" tone="good">
      {words.sealed}
    </State>
  ) : (
    <div className="space-y-2">
      <State sign="warn" tone="warn">
        {words.open}
      </State>
      <p>{words.openMeans}</p>
      <p className="text-sm text-secondary">
        <WhyOpen said={unsealed} />
      </p>
    </div>
  );
}

/** The kernel's reason in the language of the page. One that has no words here stands as the kernel has written it. */
function WhyOpen({ said }: { said: string }) {
  const { whys, whysOfFile } = useLearnWords().safety.seal;
  if (Object.hasOwn(whys, said)) return whys[said];
  const [kind = "", ...name] = said.split(": ");
  if (name.length === 0 || !Object.hasOwn(whysOfFile, kind))
    return <span lang="en">{exposed(said)}</span>;
  return (
    <>
      {whysOfFile[kind]}: <code className="break-all">{exposed(name.join(": "))}</code>
    </>
  );
}

/** One of the two parts of the kill switch. Off counts at once, also for what is on its way. */
function KillSwitch({
  field,
  isOn,
  isOld,
}: {
  field: "evolution_enabled" | "growth_enabled";
  isOn: boolean;
  /** The page could not read it again. */
  isOld: boolean;
}) {
  const words = useLearnWords().safety.kill;
  const own = words[field];
  /** How it stood when the person was asked. The question and its answer are about that, also when the switch has moved meanwhile. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const wasOn = asked ?? isOn;
  const change = useChange<{ [name in typeof field]?: boolean }, Switches>({
    method: "PUT",
    path: "/killswitch",
    touches: ["/killswitch", "/autopromote"],
  });
  const { state } = change;
  return (
    <div className="space-y-2">
      <p>
        <State sign={isOn ? "check" : "skip"} tone={isOn ? "good" : "quiet"}>
          <span className="font-medium text-primary">{own.name}</span>:{" "}
          {isOn ? words.on : words.off}
        </State>
      </p>
      <p className="text-secondary">{isOn ? own.onMeans : own.offMeans}</p>
      <ConsequenceButton
        change={change}
        onOpen={() => setAsked(isOn)}
        onClose={() => setAsked(null)}
        body={{ [field]: !wasOn }}
        look={wasOn ? "danger" : "usual"}
        title={wasOn ? own.askOff : own.askOn}
        about={<p>{wasOn ? own.willOff : own.willOn}</p>}
        yes={wasOn ? words.yesOff : words.yesOn}
        said={
          <SwitchSaid
            state={answerOf(state, (answer) => answer[field])}
            isOn={isOn}
            isOld={isOld}
            done={state.at === "done" && (state.answer[field] ? words.nowOn : words.nowOff)}
          />
        }
      >
        {isOn ? words.turnOff : words.turnOn}
        <span className="sr-only">: {own.name}</span>
      </ConsequenceButton>
    </div>
  );
}

/** What this computer may carry, as it was measured (S:A9). */
function ThisComputer() {
  const words = useLearnWords().safety.computer;
  const format = useFormat();
  const found = useRead<{ hardware: Computer }>("/ability");
  return (
    <Loaded found={found}>
      {({ hardware: { limits, at_once, newest, is_damaged } }) => (
        <div className="space-y-3">
          <Table
            caption={words.table}
            columns={[
              { name: words.what, show: ({ name }) => name },
              { name: words.most, isNumber: true, show: ({ most }) => format.number(most) },
              { name: words.now, isNumber: true, show: ({ now }) => format.number(now) },
            ]}
            rows={(["runs", "sandboxes", "test_jobs", "cron_jobs"] as const).map((key) => ({
              name: words.names[key],
              most: limits[key],
              now: at_once[key],
            }))}
            keyOf={({ name }) => name}
          />
          <p className="text-secondary">
            {is_damaged
              ? words.damaged
              : limits.basis === "careful" || newest === null
                ? words.careful
                : words.measured(format.time(newest.recorded_at))}
          </p>
        </div>
      )}
    </Loaded>
  );
}

/** What each model may change in the harness, why, and how old the evidence is. */
function Levels() {
  const words = useLearnWords().safety.levels;
  const found = useRead<{ items: readonly SiteModelLevel[] }>("/ability/levels");
  return (
    <Loaded found={found}>
      {({ items }) =>
        items.length === 0 ? (
          <p className="text-secondary">{words.none}</p>
        ) : (
          <ul className="space-y-6">
            {items.map((one) => (
              <li key={`${one.provider_id}/${one.model_id}`}>
                <OneLevel one={one} />
              </li>
            ))}
          </ul>
        )
      }
    </Loaded>
  );
}

interface Shown {
  readonly task_family: string;
  readonly passed: number;
  readonly attempts: number;
  readonly lower_bound?: number;
}

function OneLevel({ one: { provider_id, model_id, version, level } }: { one: SiteModelLevel }) {
  const words = useLearnWords().safety.levels;
  const format = useFormat();
  const { evidence, newest, rules, held_by, reason } = level;
  const isKnown = reason === "measured" || reason === "lowered";
  // The kernel counts nothing for a model that the brake holds, or that was measured too long ago. What its newest measurement showed is there.
  const shown: readonly Shown[] = evidence?.exercises ?? newest?.receipt.results ?? [];
  const atLeast = {
    name: words.atLeast,
    isNumber: true,
    show: ({ lower_bound = 0 }: Shown) => format.percent(Math.floor(lower_bound * 100) / 100),
  };
  return (
    <section className="space-y-2">
      <h3 className="font-semibold break-all">{exposed(`${provider_id}/${model_id}`)}</h3>
      <Facts>
        <Fact name={words.level}>
          <State
            sign={level.level > 0 ? "check" : "skip"}
            tone={level.level > 0 ? "good" : "quiet"}
          >
            {words.allows[level.level] ?? String(level.level)}
          </State>
        </Fact>
        <Fact name={words.why}>
          {words.reasons[reason]}
          {isKnown && held_by.length > 0 && (
            <> {words.heldBy(held_by.map((name) => words.families[name] ?? name).join(", "))}</>
          )}
        </Fact>
        <Fact name={words.version}>
          <code className="break-all">{exposed(version)}</code>
        </Fact>
        <Fact name={words.age}>
          {newest === null
            ? words.never
            : newest.age_seconds === null
              ? words.noAge
              : words.ago(
                  format.duration(newest.age_seconds * 1_000),
                  format.time(newest.recorded_at),
                )}
        </Fact>
        {level.level === 1 && rules !== null && (
          <Fact name={words.limits}>
            {words.small(rules.small_size.files, rules.small_size.lines, rules.daily.level_1)}
          </Fact>
        )}
      </Facts>
      {evidence === null && (
        <p className="text-secondary">{newest === null ? words.noEvidence : words.countsNot}</p>
      )}
      {shown.length > 0 && (
        <Table
          caption={words.evidence(`${provider_id}/${model_id}`)}
          columns={[
            {
              name: words.exercise,
              show: ({ task_family }) => words.families[task_family] ?? task_family,
            },
            { name: words.right, isNumber: true, show: ({ passed }) => format.number(passed) },
            { name: words.tries, isNumber: true, show: ({ attempts }) => format.number(attempts) },
            // The kernel says this only of what counts.
            ...(evidence === null ? [] : [atLeast]),
          ]}
          rows={shown}
          keyOf={({ task_family }) => task_family}
        />
      )}
    </section>
  );
}

interface Stopped {
  /** Null: everybody. */
  readonly name: string | null;
  readonly body: { readonly provider_id?: string; readonly model_id?: string };
  readonly row: Brake["everybody"];
}

/** Who was stopped, because of which changes, and the button that lets them go on. */
function Brakes({ brake: { everybody, models } }: { brake: Brake }) {
  const changeWords = useChangeWords();
  const held: readonly Stopped[] = [
    ...(everybody.holds ? [{ name: null, body: {}, row: everybody }] : []),
    ...models
      .filter(({ row }) => row.holds)
      .map(({ provider_id, model_id, row }) => ({
        name: `${provider_id}/${model_id}`,
        body: { provider_id, model_id },
        row,
      })),
  ];
  const { all, keep } = useKept(held, ({ name }) => name ?? "");
  return (
    <>
      {held.length === 0 && (
        <State sign="check" tone="good">
          {changeWords.brakeFree}
        </State>
      )}
      {all.length > 0 && (
        <ul className="space-y-6">
          {all.map(({ one, isHere }) => (
            <li key={one.name ?? ""}>
              <Held stopped={one} isHeld={isHere} keep={() => keep(one)} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Held({
  stopped: { name, body, row },
  isHeld,
  keep,
}: {
  stopped: Stopped;
  isHeld: boolean;
  keep: () => void;
}) {
  const words = useLearnWords().safety.brake;
  const changeWords = useChangeWords();
  const who = exposed(name ?? changeWords.everybody);
  const change = useChange<Stopped["body"], { released: boolean }>({
    method: "POST",
    path: "/brake/release",
    touches: ["/brake", "/ability", "/evolve/"],
  });
  const { state } = change;
  const [isAsking, setAsking] = useState(false);
  // The kernel holds it no longer. That is what counts, also when its answer to this page got lost or came too late. Only a window that is
  // open stays until the person has answered it or closed it.
  if (!isHeld && !isAsking)
    return (
      <div role="status">
        <State sign="check" tone="good">
          {state.at === "done" && state.answer.released ? words.released(who) : words.wasFree(who)}
        </State>
      </div>
    );
  return (
    <div className="space-y-3">
      {isHeld && (
        <>
          <State sign="stop" tone="bad">
            {changeWords.brakeHolds(who, row.failed)}
          </State>
          <p className="text-secondary">{words.means}</p>
          <ChangeLinks ids={row.candidates} />
        </>
      )}
      <ConsequenceButton
        change={change}
        onOpen={() => {
          keep();
          setAsking(true);
        }}
        onClose={() => setAsking(false)}
        body={body}
        look="danger"
        title={words.ask(who)}
        about={
          <>
            <p>{words.will(row.failed)}</p>
            <p>{words.staysBack}</p>
          </>
        }
        yes={words.yes}
      >
        {words.letGo}
        <span className="sr-only">: {who}</span>
      </ConsequenceButton>
    </div>
  );
}

/** Changes by their short names, each one leading to its page. */
function ChangeLinks({ ids }: { ids: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1 ps-5">
      {ids.map((id) => (
        <li key={id}>
          <a {...linkTo(changePath(id))} className="underline underline-offset-4">
            <code>{shortChange(id)}</code>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The last state that was known to be good, what would move, and the button that brings it back in one step. */
function WayBack() {
  const found = useRead<LastGood>("/restore/preview", { every: LOOK_AGAIN_MS });
  return <Loaded found={found}>{(now) => <LastGoodState now={now} />}</Loaded>;
}

function LastGoodState({ now }: { now: LastGood }) {
  const words = useLearnWords().safety.back;
  const changeWords = useChangeWords();
  const format = useFormat();
  /** What the window has shown when it was opened. The yes is about that, and the kernel refuses it when something has moved since. */
  const [asked, setAsked] = useState<LastGood | null>(null);
  const change = useChange<{ state_id: string; live_sha256: string }, RestoreDone>({
    method: "POST",
    path: "/restore",
    touches: ["/restore/", "/evolve/", "/brake"],
    within: WITHIN_MS,
  });
  const { state, since, back, due, compared } = now;
  if (state === null) return <p className="text-secondary">{changeWords.noGood}</p>;
  const seen = change.state.at === "refused" ? now : (asked ?? now);
  const canGo = back !== null && back.parts.length > 0;
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="font-medium">
          {changeWords.goodFrom(format.time(state.made_at), changeWords.goodWhy[state.why])}
        </p>
        {since !== null && <p>{changeWords.since(since.changes.length)}</p>}
        {due !== null && (
          <State sign="warn" tone="warn">
            {compared?.verdict === "undecided"
              ? `${changeWords.unclear} ${changeWords.untilThen}`
              : changeWords.due}
          </State>
        )}
      </div>
      {back !== null && <Moves back={back} />}
      {/* The window that is open stays, also when nothing is left to move: the person has not heard yet how it went. */}
      {(canGo || asked !== null) && (
        <ConsequenceButton
          change={change}
          body={{ state_id: seen.state?.state_id ?? state.state_id, live_sha256: seen.live_sha256 }}
          onOpen={() => setAsked(now)}
          onClose={() => setAsked(null)}
          look="danger"
          title={changeWords.askRestore}
          about={
            <>
              <p>{words.will}</p>
              {seen.back !== null && <Moves back={seen.back} />}
              {seen.since !== null && seen.since.changes.length > 0 && (
                <>
                  <p>{changeWords.since(seen.since.changes.length)}</p>
                  <ChangeLinks ids={seen.since.changes} />
                </>
              )}
            </>
          }
          yes={words.yes}
        >
          {words.go}
        </ConsequenceButton>
      )}
      {change.state.at === "done" && <Restored done={change.state.answer} />}
    </div>
  );
}

/** Each part that moves, and each one that stays with its reason. */
function Moves({ back }: { back: NonNullable<LastGood["back"]> }) {
  const changeWords = useChangeWords();
  if (back.parts.length + back.left.length === 0) return <p>{changeWords.asGood}</p>;
  return (
    <Facts>
      {back.parts.map(({ artifact_id, to_sha256 }) => (
        <Fact key={artifact_id} name={artifact_id}>
          {to_sha256 === null ? (
            changeWords.isGone
          ) : (
            <>
              {changeWords.goesTo}: <code>{to_sha256.slice(0, 12)}</code>
            </>
          )}
        </Fact>
      ))}
      {back.left.map((one) => (
        <Fact key={one.artifact_id} name={one.artifact_id}>
          <Left one={one} />
        </Fact>
      ))}
    </Facts>
  );
}

function Left({ one: { code } }: { one: RestoreDone["left"][number] }) {
  const { stays, isEdited, isDamaged } = useChangeWords();
  return (
    <State sign="warn" tone="warn">
      {stays}: {code === "ERR_HUMAN_DRIFT_DETECTED" ? isEdited : isDamaged}
    </State>
  );
}

function Restored({ done: { parts, left } }: { done: RestoreDone }) {
  const { restored, restoredLeft } = useChangeWords();
  return (
    <div role="status" className="space-y-1">
      <State sign="check" tone="good">
        {restored(parts.length).replace(/^✓ /, "")}
      </State>
      {left.length > 0 && <p>{restoredLeft(left.length).replace(/^! /, "")}</p>}
    </div>
  );
}
