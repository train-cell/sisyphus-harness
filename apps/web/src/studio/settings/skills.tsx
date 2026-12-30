/**
 * Skills (plan H9, §14): what the AI may read of the person's skills. A skill is kept or let go, and put away or brought back, each one
 * after a yes. The page runs nothing: a skill is read only when a run asks for it. Its state and its origin are what the curator says.
 */
import type { SiteSkill, SiteSkills } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, LinkButton, State } from "../../ui/parts.tsx";
import { exposed, exposedName, spokenIn } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Empty = Record<string, never>;

/** The curator names this profile when nobody has given it a tokenizer of the model: then the number is an estimate. */
const NO_TOKENIZER = "estimate-without-tokenizer";

export default function Skills(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<SiteSkills>("/skills");
  return (
    <Page title={words.skills.title} about={words.skills.about}>
      <Loaded found={found}>{(view) => <Shelf view={view} />}</Loaded>
    </Page>
  );
}

function Shelf({ view }: { view: SiteSkills }) {
  const words = useSettingsWords();
  // A skill that is put away leaves its row, and with it the row's own words: what was done is said here, above the lists.
  const [told, setTold] = useState("");
  const tell = (text: string) => setTold(text);
  const away = new Set(view.away);
  const inUse = view.skills.filter((skill) => !away.has(skill.skill));
  const format = useFormat();
  const { command } = useSigned();
  const { tokens, counted_with } = view.listing;
  const isEstimate = counted_with === "" || counted_with === NO_TOKENIZER;
  return (
    <div className="space-y-8">
      <p role="status" className="empty:hidden">
        {told}
      </p>
      <Part title={words.skills.inUse}>
        {inUse.length === 0 ? (
          <p className="text-secondary">{words.skills.none}</p>
        ) : (
          <ul className="space-y-3">
            {inUse.map((skill) => (
              <SkillRow key={skill.skill} skill={skill} tell={tell} />
            ))}
          </ul>
        )}
        {!view.counts_use && inUse.length > 0 && (
          <>
            <p className="text-secondary">{words.skills.countsAbout}</p>
            <CommandLine>{`${command} flags set evolve.observe on`}</CommandLine>
          </>
        )}
      </Part>
      {view.away.length > 0 && (
        <Part title={words.skills.away} about={words.skills.awayAbout}>
          <ul aria-label={words.skills.away} className="space-y-3">
            {view.away.map((id) => (
              <AwayRow
                key={id}
                id={id}
                listed={view.skills.find((skill) => skill.skill === id)}
                tell={tell}
              />
            ))}
          </ul>
        </Part>
      )}
      <Part title={words.skills.listing.title} about={words.skills.listing.about}>
        <Facts>
          <Fact name={words.skills.listing.size}>
            {isEstimate
              ? words.skills.listing.estimated(format.number(tokens))
              : words.skills.listing.counted(format.number(tokens), exposedName(counted_with))}
          </Fact>
          {view.listing.left > 0 && (
            <Fact name={words.skills.listing.left}>{String(view.listing.left)}</Fact>
          )}
        </Facts>
      </Part>
      {view.problems.length > 0 && (
        <Part title={words.skills.problems.title} about={words.skills.problems.about}>
          <ul className="space-y-2">
            {view.problems.map((problem) => (
              <li key={problem.where} className="rounded-md border border-subtle p-3">
                <p className="font-semibold">{exposedName(problem.where)}</p>
                <p lang="en">{exposed(problem.reason)}</p>
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Part title={words.skills.review} about={words.skills.reviewAbout}>
        <p className="flex flex-wrap items-center gap-3">
          <span className="text-secondary">{words.skills.nothingRuns}</span>
          <LinkButton to="/review" isSmall>
            {words.skills.review}
          </LinkButton>
        </p>
      </Part>
    </div>
  );
}

/** What it does. One that came with the program says it in the language of the page. What somebody has written stays as it is. */
function About({ skill }: { skill: SiteSkill }) {
  const { builtIn } = useSettingsWords().skills;
  const own = skill.source === "built-in" ? builtIn[skill.name] : undefined;
  if (own !== undefined) return <p>{own}</p>;
  if (skill.description === "") return null;
  return <p lang={spokenIn(skill.description)}>{exposed(skill.description)}</p>;
}

/** One skill with its facts and the two decisions a person can make about it. Each decision asks first and says how it went. */
function SkillRow({ skill, tell }: { skill: SiteSkill; tell: (text: string) => void }) {
  const words = useSettingsWords();
  const format = useFormat();
  const path = `/skills/${encodeURIComponent(skill.skill)}`;
  const name = exposedName(skill.name);
  const pin = useChange<Empty, unknown>({
    method: "POST",
    path: `${path}/${skill.is_pinned ? "unpin" : "pin"}`,
    touches: ["/skills"],
  });
  const archive = useChange<Empty, unknown>({
    method: "POST",
    path: `${path}/archive`,
    touches: ["/skills"],
    onDone: () => tell(words.skills.putAwayDone(name)),
  });
  const origin = words.skills.sources[skill.source] ?? exposed(skill.source);
  const stateText = words.skills.states[skill.state] ?? exposed(skill.state);
  const { uses, last_used_utc } = skill;
  const used =
    last_used_utc === null
      ? words.skills.neverUsed
      : words.skills.lastUsed(format.time(last_used_utc), uses ?? 0);
  const use = uses === null ? words.skills.notCounted : used;
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{name}</p>
      <About skill={skill} />
      <Facts>
        <Fact name={words.skills.madeBy}>{origin}</Fact>
        <Fact name={words.skills.state}>
          {skill.is_pinned ? (
            <State sign="check" tone="good">
              {words.skills.kept}
            </State>
          ) : (
            stateText
          )}
        </Fact>
        <Fact name={words.skills.asksFor}>
          {skill.asks_for.length === 0
            ? words.skills.nothingAsked
            : skill.asks_for.map((one) => exposed(one)).join(", ")}
          {skill.only_by_name && (
            <span className="block text-secondary">{words.skills.onlyByName}</span>
          )}
        </Fact>
        <Fact name={words.skills.used}>{use}</Fact>
      </Facts>
      <div className="flex flex-wrap items-start gap-3">
        <ConsequenceButton
          change={pin}
          body={{}}
          isSmall
          title={skill.is_pinned ? words.skills.letGoTitle(name) : words.skills.keepTitle(name)}
          about={skill.is_pinned ? words.skills.letGoAbout : words.skills.keepAbout}
          yes={skill.is_pinned ? words.skills.letGoYes : words.skills.keepYes}
          done={words.common.saved}
        >
          {skill.is_pinned ? words.skills.letGo : words.skills.keep}
        </ConsequenceButton>
        <ConsequenceButton
          change={archive}
          body={{}}
          isSmall
          title={words.skills.putAwayTitle(name)}
          about={words.skills.putAwayAbout}
          yes={words.skills.putAwayYes}
        >
          {words.skills.putAway}
        </ConsequenceButton>
      </div>
    </li>
  );
}

/**
 * A skill that is put away. The curator names only its ID, so the page shows its name and nothing that it does not know: not where it came
 * from, and not what it asks for.
 */
function AwayRow({
  id,
  listed,
  tell,
}: {
  id: string;
  listed: SiteSkill | undefined;
  tell: (text: string) => void;
}) {
  const words = useSettingsWords();
  const name = exposedName(listed?.name ?? id.replace(/^skill\./, ""));
  const restore = useChange<Empty, unknown>({
    method: "POST",
    path: `/skills/${encodeURIComponent(id)}/restore`,
    touches: ["/skills"],
    onDone: () => tell(words.skills.bringBackDone(name)),
  });
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{name}</p>
      {listed !== undefined && <About skill={listed} />}
      <ConsequenceButton
        change={restore}
        body={{}}
        isSmall
        title={words.skills.bringBackTitle(name)}
        about={words.skills.bringBackAbout}
        yes={words.skills.bringBackYes}
      >
        {words.skills.bringBack}
      </ConsequenceButton>
    </li>
  );
}
