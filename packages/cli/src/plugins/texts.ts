/**
 * Skills and model profiles of a place (plan §12 "Bundles", §16.5). `plugin look` shows them beside the plugins, and `plugin add PLACE NAME` copies one
 * of them among the person's own files, the way that `import home` goes (`copyItems`): it is a text, it holds no program and gets no right, so there
 * is nothing that the kit or the gate could judge. Nothing that the person has already is ever written over.
 */
import { posix } from "node:path";
import { copyItems, headOfSkill, type Item, itemOf, readOwn } from "@harness/importers";
import {
  lookAtText,
  lookThroughTexts,
  openPlace,
  type Place,
  type Room,
  type SeenText,
  SKILL_FILE,
  type Stopped,
} from "@harness/organ-sdk/hub";
import { readProfiles } from "@harness/router";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { everySignInALine } from "../show/signs.ts";
import { aFact } from "./add-words.ts";
import { concernLines, type HubWords, hubWords } from "./hub-words.ts";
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
  /** An own profile for the same version of the same model. */
  readonly other: string | null;
}

/** The text with this name, or null when the index has none. */
export async function textIn(
  place: Place,
  id: string,
  known: readonly string[],
  appHome: string,
): Promise<FoundText | null> {
  const seen = lookAtText(place, id, await andOwn(known, appHome));
  return seen === null ? null : foundOf(seen, appHome);
}

export async function textsIn(
  place: Place,
  known: readonly string[],
  room: Room,
  appHome: string,
): Promise<FoundText[]> {
  const found: FoundText[] = [];
  for (const seen of lookThroughTexts(place, await andOwn(known, appHome), room))
    found.push(await foundOf(seen, appHome));
  return found;
}

/** The person's own skills are in no store, and a name can look like one of them too. */
const andOwn = async (known: readonly string[], appHome: string): Promise<readonly string[]> => [
  ...known,
  ...(await readOwn(appHome)).skills.map(({ name }) => `skill.${name}`),
];

async function foundOf(seen: SeenText, appHome: string): Promise<FoundText> {
  const [, name = ""] = /^[a-z]+\.(.+)$/su.exec(seen.listed.id) ?? [];
  const none = { description: "", asksFor: "", isOnlyByName: false, other: null };
  const ends = (stopped: Stopped): FoundText => ({ ...{ seen, item: null, stopped }, ...none });
  if (seen.stopped !== null) return ends(seen.stopped);
  if (seen.sort === "profile") {
    const { listed, text } = seen;
    const files = [{ path: posix.basename(listed.file), bytes: Buffer.from(text ?? "") }];
    const item = await itemOf({ kind: "profile", name, from: listed.file, files }, appHome);
    const { profiles } = await readProfiles("owner", appHome);
    const other = profiles.find(
      ({ path, profile }) =>
        path !== item.to &&
        profile.model_id === listed.model_id &&
        profile.model_version === listed.model_version,
    );
    return { ...{ seen, item, stopped: null }, ...none, other: other?.path ?? null };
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
  return { seen, item, stopped: null, ...said, other: null };
}

/** For a program. As with a plugin, what the index says stands under `claimed`. */
export function textFacts({ seen, item, stopped, description, asksFor, other }: FoundText) {
  const { sort, listed, concerns } = seen;
  return {
    ...{ id: listed.id, sort, claimed: listed, stopped, concerns },
    ...{ state: item?.state ?? null, to: item?.to ?? null, other_for_the_model: other },
    ...(seen.sort === "skill"
      ? { description, asks_for: asksFor, files: seen.files.map(({ path }) => path) }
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
    ...aboutIt(own, found, width),
    ...(stopped === null
      ? []
      : [aFact(hub.ends(hub.step(stopped.step), stopped.code, stopped.detail), width)]),
    ...concernLines(hub, seen.concerns, width),
  ];
}

function wholeText(hub: HubWords, own: TextWords, found: FoundText, width: number): string[] {
  const { seen, stopped, item } = found;
  if (stopped !== null || item === null) return shortText({ hub, own }, found, width);
  return [
    everySignInALine(headOf(own, seen)),
    ...aboutIt(own, found, width),
    own.files,
    ...(seen.sort === "skill"
      ? seen.files.map(({ path }) => aFact(`${seen.listed.folder}/${path}`, width))
      : [aFact(seen.listed.file, width)]),
    "",
    ...(seen.concerns.length === 0
      ? [own.nothing]
      : [hub.concernsHead, ...concernLines(hub, seen.concerns, width), own.concernsEnd]),
    "",
    seen.sort === "skill" ? own.noTrial : own.unproven,
    everySignInALine(own.goesTo(item.to)),
  ];
}

const headOf = (own: TextWords, { sort, listed }: SeenText): string =>
  sort === "skill" && "license" in listed
    ? `${listed.id} · ${own.skill} · ${listed.license}`
    : `${listed.id} · ${own.profile}`;

const aboutIt = (own: TextWords, found: FoundText, width: number): string[] =>
  [
    found.description,
    ...(found.seen.sort === "profile"
      ? [own.model(found.seen.listed.model_id, found.seen.listed.model_version)]
      : []),
    found.asksFor === "" ? "" : own.asksFor(found.asksFor),
    found.isOnlyByName ? own.onlyByName : "",
    found.item === null ? "" : own.state[found.item.state],
    found.other === null ? "" : own.otherProfile(found.other),
  ]
    .filter((text) => text !== "")
    .map((text) => aFact(text, width));

/** `plugin look PLACE NAME` for a text. */
export function lookAtOne({ io, output, look }: Invocation, found: FoundText): ExitCode {
  const [hub, own] = [hubWords(languageOf(io.env)), textWords(languageOf(io.env))];
  output.result(textFacts(found), () =>
    [
      ...[hub.onlyRead, "", ...wholeText(hub, own, found, look.width)],
      ...(found.stopped === null ? ["", own.addNext(found.seen.listed.id)] : []),
    ].join("\n"),
  );
  return found.stopped === null ? EXIT.success : EXIT.failedCheck;
}

/** `plugin add PLACE NAME` for a text: it is shown, a person says yes, and exactly the bytes that were shown are copied. */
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
  if (isKeptName(id)) return refuse("ERR_PART_NAME", own.kept(id));
  // Two skills with one name are both refused by that name, so this copy would take the use of the other one away.
  if (known.includes(id)) return refuse("ERR_PART_NAME", own.inTheStore(id));
  if (item.state === "same") return refuse("ERR_SAME_VERSION", own.same(item.to));
  if (item.state === "different") return refuse("ERR_ALREADY_THERE", own.different(item.to));
  if (other !== null)
    return refuse("ERR_SAME_MODEL", `${own.otherProfile(other)}. ${own.unchanged}`);

  output.note(wholeText(hub, own, found, look.width).join("\n"));
  if (!hasPerson(io)) throw new PersonNeeded(own.nobody);
  if (!(await askYes(io, own.question, own.unchanged))) throw new PersonNeeded(own.unchanged);

  // Whoever has read the files themselves has read what lies there, so it has to be the same still.
  const again = await textIn(openPlace(folder), id, known, kernel.appHome);
  if (again?.item?.id !== item.id) return refuse("ERR_DIGEST", own.changed);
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
    everySignInALine(own.copied(id, item.to)),
  );
  return EXIT.success;
}
