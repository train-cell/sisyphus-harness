/**
 * `plugin look PLACE [NAME]` (plan §12, §16.5): what lies in a place with plugins of somebody else, before anybody adds one. It only reads: no
 * program of the place is started, also not git, nothing is stored, and no connection is opened. `plugin add PLACE NAME` begins with the same
 * look (`chosenIn`) and then goes the one way that every plugin of a stranger goes (`add.ts`).
 */
import { lstatSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { OrganError, type Plugin } from "@harness/organ-sdk";
import {
  isAddress,
  type Listed,
  lookAt,
  lookThrough,
  newsOf,
  openPlace,
  type Place,
  Room,
  type Seen,
  withdrawalOf,
} from "@harness/organ-sdk/hub";
import type { KernelClient } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { realAt } from "../look-at.ts";
import { everySignInALine } from "../show/signs.ts";
import { ROOT } from "../trials/python.ts";
import { type AddWords, addWords, aFact, factLines, grantText, rightLines } from "./add-words.ts";
import { concernLines, concernText, type HubWords, hubWords } from "./hub-words.ts";
import { withoutOrders } from "./repeat.ts";
import { type From, type InTheStore, inTheStore, type Standing, standingIn } from "./standing.ts";
import { textWords } from "./text-words.ts";
import {
  copiesWithdrawn,
  type FoundText,
  lookAtOne,
  shortText,
  textFacts,
  textIn,
  textsIn,
} from "./texts.ts";
import { isFolder, isKeptName } from "./version.ts";

type System = Pick<KernelClient, "call">;

export async function lookInto(invocation: Invocation): Promise<ExitCode> {
  const { given, io } = invocation;
  const [typed = "", said] = given.places;
  // A keyboard, or a name copied from a folder, can write the letters of a Greek name in two pieces.
  const name = said?.normalize("NFC");
  return lookIntoPlace(invocation, { typed, name, folder: resolve(io.cwd, typed) });
}

export interface PlaceToLook {
  /** As the person has written it. */
  readonly typed: string;
  readonly folder: string;
  readonly name: string | undefined;
  /** What to do next, when it is another thing than usual. */
  readonly next?: string;
  /** The address that the folder was fetched from. The folder itself is gone afterwards. */
  readonly from?: From;
}

export async function lookIntoPlace(
  invocation: Invocation,
  { typed, folder, name, next, from }: PlaceToLook,
): Promise<ExitCode> {
  const { io, output, kernel, look } = invocation;
  const [words, adding] = [hubWords(languageOf(io.env)), addWords(languageOf(io.env))];
  const own = textWords(languageOf(io.env));
  const where = from === undefined ? { place: folder } : { place: from.address, from };
  const refuse = (code: string, text: string): ExitCode => {
    output.result({ refused: code, ...where }, () => look.warn(text));
    return EXIT.invalidRequest;
  };
  const no = await whyNoPlace(words, adding, typed, folder, kernel.appHome);
  if (no !== null) return refuse(no.code, no.text);
  let place: Place;
  let seen: readonly Seen[];
  let texts: readonly FoundText[];
  const system = await kernel.system();
  const store = await inTheStore(system);
  try {
    place = openPlace(folder);
    const known = namesLike(place.index?.plugins ?? [], store);
    if (name === undefined) {
      const room = new Room();
      seen = lookThrough(place, known, room);
      texts = await textsIn(place, known, room, kernel.appHome);
    } else {
      const text = await textIn(place, name, known, kernel.appHome);
      if (text !== null) return lookAtOne(invocation, text);
      [seen, texts] = [[lookAt(place, name, known)], []];
    }
  } catch (error) {
    if (!(error instanceof OrganError)) throw error;
    return refuse(error.code, words.refused(error.code, everySignInALine(error.message)));
  }
  const found: Found[] = [];
  for (const one of seen) found.push({ seen: one, standing: await standsAs(system, one) });
  const used = await usedAndWithdrawn(system, place);
  const copies = copiesWithdrawn(place, kernel.appHome);
  const isOne = name !== undefined || place.index === null;

  output.result(
    {
      ...where,
      has_index: place.index !== null,
      ...withoutOrders({
        ...{ concerns: place.concerns, plugins: found.map(factsOf), withdrawn_in_use: used },
        ...{ texts: texts.map(textFacts), withdrawn_copies: copies },
      }),
    },
    () =>
      [
        ...(isOne ? [] : [words.place(seen.length, texts.length)]),
        words.onlyRead,
        ...(place.concerns.length === 0
          ? []
          : ["", words.indexHead, ...concernLines(words, place.concerns, look.width)]),
        ...found.flatMap((one) => [
          "",
          ...(isOne
            ? wholeLines(words, adding, one, look.width)
            : shortLines(words, adding, one, look.width)),
        ]),
        ...texts.flatMap((text) => ["", ...shortText({ hub: words, own }, text, look.width)]),
        ...(used.length + copies.length === 0 ? [] : [""]),
        ...used.flatMap(({ id, version, why }) => [
          look.warn(words.usedAndWithdrawn(id, version)),
          aFact(words.whyWithdrawn(why), look.width),
        ]),
        ...copies.flatMap(({ at, is_this_one, why }) => [
          look.warn(everySignInALine(own.withdrawnCopy(at, is_this_one))),
          aFact(words.whyWithdrawn(why), look.width),
        ]),
        ...(isOne ? [] : ["", words.noProof, next ?? words.lookNext]),
      ].join("\n"),
  );
  return isOne && !found.every((one) => canCome(adding, one)) ? EXIT.failedCheck : EXIT.success;

  async function standsAs(at: System, { plugin }: Seen): Promise<Found["standing"]> {
    if (plugin === null) return null;
    const { organ_id } = plugin.manifest;
    if (isKeptName(organ_id)) return { is: "kept" };
    return standingIn(store, at, kernel.appHome, organ_id);
  }

  /** What is in use here and was withdrawn by this hub, also when the hub does not list it any more. */
  async function usedAndWithdrawn(
    at: System,
    { index }: Place,
  ): Promise<{ id: string; version: string; why: string }[]> {
    const notes = index?.withdrawn ?? [];
    const used: { id: string; version: string; why: string }[] = [];
    for (const id of new Set(notes.map((note) => note.id))) {
      if (!store.live.has(id)) continue;
      const standing = await standingIn(store, at, kernel.appHome, id);
      const note = standing.is === "live" ? withdrawalOf(notes, standing) : null;
      if (standing.is === "live" && note !== null)
        used.push({ id, version: standing.manifest.version, why: note.why });
    }
    return used;
  }
}

/** A plugin of the place, and what the store has under its name. */
interface Found {
  readonly seen: Seen;
  /** `kept`: the harness keeps this name for itself, and `plugin add` refuses it. */
  readonly standing: Standing | { readonly is: "kept" } | null;
}

/** Whether `plugin add` would get as far as the kit with it. */
const canCome = (adding: AddWords, found: Found): boolean =>
  found.seen.stopped === null && whyNoPlaceHere(adding, found) === null;

/** What `plugin add` would say in the place of its question, or null. The line about its name says it already for one that belongs to the harness. */
function whyNoPlaceHere(adding: AddWords, { seen: { plugin }, standing }: Found): string | null {
  if (plugin === null || standing === null || standing.is === "new") return null;
  const { organ_id } = plugin.manifest;
  if (standing.is === "away") return adding.away(organ_id, standing.byOwner);
  if (standing.is === "damaged") return adding.damaged(organ_id);
  if (standing.is !== "live") return "";
  const { step, differs } = newsOf(standing, plugin);
  if (differs.others.length + differs.more.length + differs.gone.length > 0)
    return `${adding.otherRights(organ_id).replace(/:$/u, ".")} ${adding.wayOut(organ_id)}`;
  return step === "same" ? adding.same(organ_id) : null;
}

/** For a program. What the index says stands under `claimed`, and everything beside it was read here. */
function factsOf({ seen, standing }: Found) {
  const { folder, listed, plugin, stopped, concerns, withdrawn } = seen;
  const { organ_id, version, owner, purpose, kind, ring, permissions } = plugin?.manifest ?? {};
  const news =
    plugin !== null && standing?.is === "live"
      ? { in_use: standing.manifest.version, ...newsOf(standing, plugin) }
      : null;
  return {
    id: organ_id ?? listed?.id ?? null,
    folder,
    ...{ version, owner, purpose, kind, ring, rights: permissions, pin: plugin?.pin },
    ...{ claimed: listed, stopped, concerns, withdrawn, standing: standing?.is ?? null, news },
  };
}

/** One plugin of many: who it is, what it may do, what it has to do with the one in use, and how much there is to know about it. */
function shortLines(words: HubWords, adding: AddWords, found: Found, width: number): string[] {
  const { listed, plugin, stopped, concerns } = found.seen;
  const { organ_id, version, kind, owner, permissions } = plugin?.manifest ?? {};
  const name = [
    ...[organ_id ?? listed?.id, version ?? listed?.version],
    ...["·", kind ?? listed?.kind, "·", owner ?? listed?.owner, "·", listed?.license ?? "–"],
  ].join(" ");
  return [
    everySignInALine(name),
    ...(plugin === null
      ? []
      : [
          aFact(
            `${words.rights} ${permissions?.length ? permissions.flatMap(({ permission, scopes }) => scopes.map((scope) => grantText(adding, { permission, scope }))).join("; ") : adding.noRights}`,
            width,
          ),
        ]),
    ...standingLines(words, adding, found, width),
    ...stoppedLines(words, found.seen, width),
    ...(stopped !== null && plugin === null ? [] : concernLines(words, concerns, width)),
  ];
}

function wholeLines(words: HubWords, adding: AddWords, found: Found, width: number): string[] {
  const { listed, plugin, stopped, concerns } = found.seen;
  if (plugin === null || stopped !== null)
    return [
      everySignInALine(listed?.id ?? plugin?.manifest.organ_id ?? ""),
      ...(plugin === null ? [] : rightLines(adding, plugin.manifest, [])),
      ...stoppedLines(words, found.seen, width),
      ...(plugin === null ? [] : ["", ...concernText(words, concerns, width)]),
    ];
  const { manifest, pin } = plugin;
  const why = whyNoPlaceHere(adding, found);
  return [
    adding.new(manifest.organ_id),
    ...factLines(adding, { manifest, pin, license: listed?.license ?? "–", live: null, width }),
    words.rights,
    ...rightsOf(adding, plugin.manifest.permissions),
    ...standingLines(words, adding, found, width),
    ...(listed?.evidence ? [aFact(words.claimed(words.claims(listed.evidence)), width)] : []),
    "",
    ...concernText(words, concerns, width),
    "",
    ...(why === null
      ? [listed === null ? words.addFolder : words.addNext(manifest.organ_id)]
      : why === ""
        ? []
        : [why]),
  ];
}

/** Nobody has allowed anything yet, so no right has a sign before it that says so. */
const rightsOf = (
  adding: AddWords,
  permissions: NonNullable<Seen["plugin"]>["manifest"]["permissions"],
): string[] =>
  permissions.length === 0
    ? [`  ${adding.noRights}`]
    : permissions.flatMap(({ permission, scopes }) =>
        scopes.map((scope) => `  · ${grantText(adding, { permission, scope })}`),
      );

function stoppedLines(words: HubWords, { stopped, withdrawn }: Seen, width: number): string[] {
  if (stopped === null) return [];
  return [
    aFact(words.ends(words.step(stopped.step), stopped.code, stopped.detail), width),
    ...(withdrawn === null ? [] : [aFact(words.whyWithdrawn(withdrawn.why), width)]),
  ];
}

function standingLines(
  words: HubWords,
  adding: AddWords,
  { seen: { plugin }, standing }: Found,
  width: number,
): string[] {
  if (plugin === null || standing === null) return [];
  if (standing.is !== "live") return [aFact(words.standing[standing.is], width)];
  return newsLines(words, adding, standing, plugin, width);
}

type There = Parameters<typeof newsOf>[1];

/** What is different from the version in use: the step of its number, and each right, owner, kind or ring that is another one. */
export function newsLines(
  words: HubWords,
  adding: AddWords,
  inUse: There,
  there: There,
  width: number,
): string[] {
  const { step, differs } = newsOf(inUse, there);
  return [
    aFact(words.news(step, inUse.manifest.version), width),
    ...differs.others.map((what) =>
      aFact(adding.other(what, inUse.manifest[what], there.manifest[what]), width),
    ),
    ...differs.more.map((one) => aFact(adding.more(grantText(adding, one)), width)),
    ...differs.gone.map((one) => aFact(adding.gone(grantText(adding, one)), width)),
  ];
}

const SKILLS = join(ROOT, "defaults", "skills");
/** What the harness writes for itself begins with one of these (`isNameOfOurs`). */
const OURS = ["rule", "flags", "context"];

/** The names that a plugin could be taken for: the skills that come with the program, its own parts, and what is in use or in the archive. */
export const namesLike = (
  listed: readonly Pick<Listed, "id">[],
  store: InTheStore,
): readonly string[] => [
  ...(isFolder(SKILLS) ? readdirSync(SKILLS).map((name) => `skill.${name}`) : []),
  ...listed.flatMap(({ id }) => {
    const at = id.indexOf(".");
    return at === -1 ? [] : OURS.map((first) => first + id.slice(at));
  }),
  ...store.live.keys(),
  ...store.away.keys(),
];

/** Why nobody looks at this path at all, or null. */
export async function whyNoPlace(
  words: HubWords,
  adding: AddWords,
  typed: string,
  folder: string,
  appHome: string,
): Promise<{ readonly code: string; readonly text: string } | null> {
  const named = everySignInALine(folder);
  if (!isFolder(folder))
    return isAddress(typed)
      ? { code: "ERR_ADDRESS", text: words.address }
      : { code: "ERR_NO_FOLDER", text: adding.noFolder(named) };
  if (lstatSync(folder).isSymbolicLink()) return { code: "ERR_LINK", text: adding.link(named) };
  if (await isInside(folder, appHome)) return { code: "ERR_IN_HOME", text: adding.inHome(named) };
  return null;
}

/** Whether the folder is the home of the program or lies inside it, also by way of a link: a plugin of somebody else is added from outside. */
export async function isInside(folder: string, home: string): Promise<boolean> {
  const real = async (path: string) => (await realAt(path)) ?? path;
  const place = relative(await real(home), await real(folder));
  return place !== ".." && !place.startsWith("../") && !isAbsolute(place);
}

/** The plugin of this name in this place, for `plugin add`: one that ended at a step of the look is not added. */
export function chosenIn(
  words: HubWords,
  folder: string,
  name: string,
  store: InTheStore,
): Seen & { readonly listed: Listed; readonly plugin: Plugin } {
  const place = openPlace(folder);
  const seen = lookAt(place, name, namesLike(place.index?.plugins ?? [], store));
  const plugin = whatCame(words, seen);
  if (seen.listed === null) throw new TypeError("a plugin with a name was not listed");
  return { ...seen, listed: seen.listed, plugin };
}

/** The same for whoever knows the ID and not whether the place has an index: without one it is the plugin itself. */
export function pluginIn(words: HubWords, folder: string, id: string, store: InTheStore): Plugin {
  const place = openPlace(folder);
  if (place.index !== null) return chosenIn(words, folder, id, store).plugin;
  const [seen] = lookThrough(place, namesLike([], store));
  if (seen === undefined) throw new TypeError("a place without an index was not looked at");
  return whatCame(words, seen);
}

function whatCame(words: HubWords, { plugin, stopped, withdrawn }: Seen): Plugin {
  if (stopped !== null) {
    const why = withdrawn === null ? "" : `; ${words.whyWithdrawn(withdrawn.why)}`;
    throw new OrganError(stopped.code, `${words.step(stopped.step)}: ${stopped.detail}${why}`);
  }
  if (plugin === null) throw new TypeError("a plugin that did not end was not read");
  return plugin;
}
