/**
 * Skills and model profiles of a place (plan §12 "Bundles", §16.5). `plugin look` shows them beside the plugins, and `plugin add PLACE NAME` copies one
 * of them among the person's own files, the way that `import home` goes (`copyItems`): it is a text, it holds no program and gets no right, so there
 * is nothing that the kit or the gate could judge. Nothing that the person has already is ever written over.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  copyItems,
  headOfSkill,
  type Item,
  itemOf,
  OWN,
  readOwn,
  sameName,
} from "@harness/importers";
import { OrganError, readFolder, sha256Of, versionDigest } from "@harness/organ-sdk";
import {
  lookAtText,
  lookThroughTexts,
  noteAbout,
  openPlace,
  type Place,
  type Room,
  type SeenText,
  SKILL_FILE,
  type Stopped,
  tellable,
} from "@harness/organ-sdk/hub";
import { readProfiles } from "@harness/router";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { wrapped } from "../show/look.ts";
import { everySignInALine, everySignInLines } from "../show/signs.ts";
import { aFact } from "./add-words.ts";
import { concernLines, type HubWords, hubWords } from "./hub-words.ts";
import { withoutOrders } from "./repeat.ts";
import { type TextWords, textWords } from "./text-words.ts";
import { isKeptName } from "./version.ts";

export interface FoundText {
  readonly seen: SeenText;
  /** What `plugin add` would copy. Null when it ended at a step. */
  readonly item: Item | null;
  readonly stopped: Stopped | null;
  /** What a skill says about itself. */
  readonly description: string;
  readonly asksFor: string;
  readonly isOnlyByName: boolean;
  /** What has its place already, under this name or for this model: then nothing is copied, whatever the person says. */
  readonly other: Other | null;
}

/**
 * A skill of the harness, a part in the store, a skill of the person, a command of theirs that the name would call instead, or a profile of theirs
 * for the same version of the same model. `retired`: nothing is in its place, and a profile that says this of itself is followed by no run.
 */
interface Other {
  readonly is: "kept" | "stored" | "own" | "command" | "model" | "retired";
  /** Its ID, or its place in the home. */
  readonly what: string;
}

/** The text with this name, or null when the index has none. */
export async function textIn(
  place: Place,
  id: string,
  known: readonly string[],
  appHome: string,
): Promise<FoundText | null> {
  const own = await readOwn(appHome);
  const seen = lookAtText(place, id, andOwn(known, own));
  return seen === null ? null : foundOf(seen, { known, own, appHome });
}

export async function textsIn(
  place: Place,
  known: readonly string[],
  room: Room,
  appHome: string,
): Promise<FoundText[]> {
  const found: FoundText[] = [];
  const own = await readOwn(appHome);
  for (const seen of lookThroughTexts(place, andOwn(known, own), room))
    found.push(await foundOf(seen, { known, own, appHome }));
  return found;
}

type Own = Awaited<ReturnType<typeof readOwn>>;

/** The person's own skills are in no store, and a name can look like one of them too. */
const andOwn = (known: readonly string[], { skills }: Own): readonly string[] => [
  ...known,
  ...skills.map(({ name }) => `skill.${name}`),
];

interface Here {
  /** The skills of the harness, and what is in the store. */
  readonly known: readonly string[];
  readonly own: Own;
  readonly appHome: string;
}

/** The ID without its kind: `notes` for `skill.notes`. */
const nameOf = (id: string): string => /^[a-z]+\.(.+)$/su.exec(id)?.[1] ?? "";

async function foundOf(seen: SeenText, here: Here): Promise<FoundText> {
  const { appHome } = here;
  const name = nameOf(seen.listed.id);
  const none = { description: "", asksFor: "", isOnlyByName: false, other: null };
  const ends = (stopped: Stopped): FoundText => ({ ...{ seen, item: null, stopped }, ...none });
  if (seen.stopped !== null) return ends(seen.stopped);
  if (seen.sort === "profile") {
    const { listed, text } = seen;
    const files = [{ path: posix.basename(listed.file), bytes: Buffer.from(text ?? "") }];
    const item = await itemOf({ kind: "profile", name, from: listed.file, files }, appHome);
    const { profiles } = await readProfiles("owner", appHome);
    if (seen.profile?.status === "retired")
      return {
        ...{ seen, item, stopped: null },
        ...none,
        other: { is: "retired", what: listed.id },
      };
    const twin = profiles.find(
      ({ path, profile }) =>
        path !== item.to &&
        profile.status !== "retired" &&
        profile.model_id === listed.model_id &&
        profile.model_version === listed.model_version,
    );
    const other: Other | null = twin === undefined ? null : { is: "model", what: twin.path };
    return { ...{ seen, item, stopped: null }, ...none, other };
  }
  const { listed, files } = seen;
  const page = files.find(({ path }) => path === SKILL_FILE)?.bytes ?? new Uint8Array(0);
  const said = headOfSkill(Buffer.from(page).toString("utf8"));
  if (typeof said === "string")
    return ends({ step: "manifest", code: "ERR_MANIFEST", detail: `${SKILL_FILE}: ${said}` });
  if (said.name !== name)
    return ends({
      ...{ step: "index", code: "ERR_INDEX" },
      detail: `the index calls it ${name}, and ${SKILL_FILE} calls it ${said.name}`,
    });
  const item = await itemOf({ kind: "skill", name, from: listed.folder, files }, appHome);
  return { seen, item, stopped: null, ...said, other: sameNamed(name, item, here) };
}

/**
 * Two skills whose names count as the same are both refused by that name (`onlyClear` of the importers): a copy would take the use of the other one
 * away. So `my_notes` never comes beside `my-notes`.
 */
function sameNamed(name: string, { to, state }: Item, { known, own }: Here): Other | null {
  const isSame = (other: string) => sameName(other) === sameName(name);
  const id = known.find((one) => one.startsWith("skill.") && isSame(one.slice("skill.".length)));
  if (id !== undefined) return { is: isKeptName(id) ? "kept" : "stored", what: id };
  const twin = own.skills.find((one) => isSame(one.name) && one.folder !== to);
  if (twin !== undefined) return { is: "own", what: twin.folder };
  // A call by name takes a command before a skill (`oneOf` in work/named.ts), and only one with exactly this name.
  const command = own.commands.find((one) => one.name === name);
  return command === undefined || state === "same" ? null : { is: "command", what: command.path };
}

/** Something of the person that this hub has taken back. `is_this_one`: its files are the withdrawn ones. Otherwise only its name is known. */
export interface WithdrawnCopy {
  readonly id: string;
  /** Its place in the home. */
  readonly at: string;
  readonly is_this_one: boolean;
  readonly why: string;
}

/** A copied text is in no store, so its own files say whether it is one that the hub does not want to have given any more. */
export function copiesWithdrawn({ index }: Place, appHome: string): WithdrawnCopy[] {
  const notes = index?.withdrawn ?? [];
  const listed = [...(index?.skills ?? []), ...(index?.profiles ?? [])];
  return [...new Set(notes.map(({ id }) => id))].flatMap((id): WithdrawnCopy[] => {
    // The hub writes the name, and `skill...` would be the folder above.
    const [, sort, name] = /^(skill|profile)\.([\p{L}\p{N}_][^/]*)$/su.exec(id) ?? [];
    if (sort === undefined) return [];
    const at = sort === "skill" ? `${OWN.skills}/${name}` : `${OWN.profiles}/${name}.json`;
    if (!existsSync(join(appHome, at))) return [];
    const sha256 = digestOf(sort, join(appHome, at));
    const note = noteAbout(notes, id, null, sha256);
    if (note === null) return [];
    const isListed = listed.some((one) => one.id === id && one.sha256 === sha256);
    return [{ id, at, is_this_one: note.pin !== null || isListed, why: note.why }];
  });
}

/** The digest that an index has of such a text, or null when it cannot be one of a hub. */
function digestOf(sort: string, place: string): string | null {
  try {
    if (sort === "profile") return sha256Of(readFileSync(place));
    return versionDigest(readFolder(place, new Set()));
  } catch (error) {
    // intentionally ignored: whatever a hub would refuse did not come from one, and its name is still told
    if (error instanceof OrganError || (error as { code?: unknown }).code !== undefined)
      return null;
    throw error;
  }
}

/** For a program. As with a plugin, what the index says stands under `claimed`. */
export function textFacts({ seen, item, stopped, description, asksFor, other }: FoundText) {
  const { sort, listed, concerns } = seen;
  return {
    ...{ id: listed.id, sort, claimed: listed, stopped, concerns },
    ...{ state: item?.state ?? null, to: item?.to ?? null, in_its_place: other },
    ...(seen.sort === "skill"
      ? { description, asks_for: asksFor, files: seen.files.map(({ path }) => tellable(path)) }
      : { model_id: seen.profile?.model_id, model_version: seen.profile?.model_version }),
  };
}

/** One of many: what it is, what it says about itself, and how much there is to know about it. */
export function shortText(
  { hub, own }: { readonly hub: HubWords; readonly own: TextWords },
  found: FoundText,
  width: number,
): string[] {
  const { seen, stopped } = found;
  return [
    everySignInALine(headOf(own, seen)),
    ...aboutIt(hub, own, found, width),
    ...(stopped === null
      ? []
      : [aFact(hub.ends(hub.step(stopped.step), stopped.code, stopped.detail), width)]),
    ...(stopped === null || seen.withdrawn === null
      ? []
      : [aFact(hub.whyWithdrawn(seen.withdrawn.why), width)]),
    ...concernLines(hub, seen.concerns, width),
  ];
}

function wholeText(hub: HubWords, own: TextWords, found: FoundText, width: number): string[] {
  const { seen, stopped, item } = found;
  if (stopped !== null || item === null) return shortText({ hub, own }, found, width);
  return [
    everySignInALine(headOf(own, seen)),
    ...aboutIt(hub, own, found, width),
    own.files,
    ...(seen.sort === "skill"
      ? seen.files.map(({ path }) => aFact(`${seen.listed.folder}/${tellable(path)}`, width))
      : [aFact(seen.listed.file, width)]),
    "",
    ...(seen.concerns.length === 0
      ? [own.nothing]
      : [hub.concernsHead, ...concernLines(hub, seen.concerns, width), own.concernsEnd]),
    "",
    seen.sort === "skill" ? own.noTrial(seen.listed.id.slice("skill.".length)) : own.unproven,
    ...(isFree(found) ? [everySignInALine(own.goesTo(item.to))] : []),
  ];
}

/** Whether a yes would copy it: nothing is ever written over what is there. */
const isFree = ({ stopped, item, other }: FoundText): boolean =>
  stopped === null && item?.state === "new" && other === null;

const headOf = (own: TextWords, { sort, listed }: SeenText): string =>
  sort === "skill" && "license" in listed
    ? `${listed.id} · ${own.skill} · ${listed.license}`
    : `${listed.id} · ${own.profile}`;

const aboutIt = (hub: HubWords, own: TextWords, found: FoundText, width: number): string[] =>
  [
    hub.said(found.description),
    ...(found.seen.sort === "profile"
      ? [own.model(found.seen.listed.model_id, found.seen.listed.model_version)]
      : []),
    found.asksFor === "" ? "" : own.asksFor(hub.said(found.asksFor)),
    found.isOnlyByName ? own.onlyByName : "",
    found.item === null || found.other !== null ? "" : own.state[found.item.state],
    found.other === null
      ? ""
      : own.other[found.other.is](found.other.what, nameOf(found.seen.listed.id)),
  ]
    .filter((text) => text !== "")
    .map((text) => aFact(text, width));

/** So much of a text stands above the question. */
const [MOST_LINES, MOST_LETTERS] = [60, 20_000];

/** What the person says yes to, its page first. Each line has a sign before it, so that none can pass for a line of ours. */
function itsWords(own: TextWords, place: string, seen: SeenText, width: number): string[] {
  const files =
    seen.sort === "skill"
      ? [...seen.files]
          .sort((a, b) => Number(b.path === SKILL_FILE) - Number(a.path === SKILL_FILE))
          .map(({ path, bytes }) => ({ path, text: Buffer.from(bytes).toString("utf8") }))
      : [{ path: seen.listed.file, text: seen.text ?? "" }];
  const lines = files.flatMap(({ path, text }) => [
    `  ┌ ${everySignInALine(path)}`,
    ...wrapped(everySignInLines(text.slice(0, MOST_LETTERS).trimEnd()), width - 4)
      .split("\n")
      .map((line) => `  │ ${line}`),
  ]);
  const isAll =
    lines.length <= MOST_LINES && files.every(({ text }) => text.length <= MOST_LETTERS);
  const where = seen.sort === "skill" ? join(place, seen.listed.folder) : place;
  return [
    own.itsWords,
    ...lines.slice(0, MOST_LINES),
    ...(isAll ? [] : [aFact(own.more(where), width)]),
  ];
}

/** `plugin look PLACE NAME` for a text. */
export function lookAtOne({ io, output, look }: Invocation, found: FoundText): ExitCode {
  const [hub, own] = [hubWords(languageOf(io.env)), textWords(languageOf(io.env))];
  const canCome = isFree(found);
  output.result(withoutOrders(textFacts(found)), () =>
    [
      ...[hub.onlyRead, "", ...wholeText(hub, own, found, look.width)],
      ...(canCome ? ["", own.addNext(found.seen.listed.id)] : []),
    ].join("\n"),
  );
  return canCome ? EXIT.success : EXIT.failedCheck;
}

const REFUSED: Readonly<Record<Other["is"], string>> = {
  kept: "ERR_PART_NAME",
  stored: "ERR_PART_NAME",
  command: "ERR_PART_NAME",
  own: "ERR_ALREADY_THERE",
  model: "ERR_SAME_MODEL",
  retired: "ERR_RETIRED",
};

/** `plugin add PLACE NAME` for a text: it is shown with its words, a person says yes, and exactly the bytes that were shown are copied. */
export async function takeText(
  invocation: Invocation,
  folder: string,
  found: FoundText,
  known: readonly string[],
): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const [hub, own] = [hubWords(languageOf(io.env)), textWords(languageOf(io.env))];
  const { stopped, item, other, seen } = found;
  const { id } = seen.listed;
  const refuse = (code: string, text: string): ExitCode => {
    output.result({ refused: code, id }, () => look.warn(everySignInALine(text)));
    return EXIT.invalidRequest;
  };
  if (given.options.rights !== undefined || given.options.license !== undefined)
    throw new UsageError(own.noRights);
  if (stopped !== null || item === null)
    return refuse(
      stopped?.code ?? "ERR_INDEX",
      stopped === null ? "" : hub.ends(hub.step(stopped.step), stopped.code, stopped.detail),
    );
  if (item.state === "same" && other === null) return refuse("ERR_SAME_VERSION", own.same(item.to));
  if (item.state === "different" && other === null)
    return refuse("ERR_ALREADY_THERE", own.different(item.to));
  if (other !== null) {
    const why = `${own.other[other.is](other.what, nameOf(id))}. ${own.unchanged}`;
    return refuse(REFUSED[other.is], why);
  }

  // Only for eyes: without a person the reader can be a model, and these are the words of a stranger.
  if (hasPerson(io)) output.note([...itsWords(own, folder, seen, look.width), ""].join("\n"));
  output.note(wholeText(hub, own, found, look.width).join("\n"));
  if (!hasPerson(io)) throw new PersonNeeded(own.nobody);
  if (!(await askYes(io, own.question, own.unchanged))) throw new PersonNeeded(own.unchanged);

  // Whoever has read the files themselves has read what lies there, so it has to be the same still.
  const again = await textIn(openPlace(folder), id, known, kernel.appHome);
  if (again?.item?.id !== item.id || again.stopped !== null || again.other !== null)
    return refuse("ERR_DIGEST", own.changed);
  const [done] = await copyItems({ items: [item], notes: [] }, [item.id], kernel.appHome, {
    signal: io.interrupted,
  });
  if (done?.result !== "copied") {
    output.result({ refused: "ERR_COPY", id, why: done?.why }, () =>
      look.warn(everySignInALine(`${done?.why ?? ""}. ${own.unchanged}`)),
    );
    return EXIT.failedCheck;
  }
  output.result({ added: true, id, to: item.to, concerns: seen.concerns }, () =>
    everySignInALine(
      seen.sort === "skill"
        ? own.copied(id, item.to, id.slice("skill.".length))
        : own.profileCopied(id, item.to),
    ),
  );
  return EXIT.success;
}
