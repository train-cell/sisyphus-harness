/**
 * `plugin bundle [NAME...] --to FOLDER` (plan §12 "Bundles", §16.5): plugins in use, own skills and own profiles of models as a folder that somebody
 * else can look at with `plugin look`. Only what the person names goes, a profile only after a question of its own, and there is no way in here for a
 * note, a conversation, a learned rule or a key. Before the folder gets its name it is looked at twice: as a stranger would (the hub of the SDK), and
 * with the scan of `overlay export` for everything that is the person's (`python/harness_evolve/overlay/export`). It sends nothing.
 */
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readOwn } from "@harness/importers";
import { loadSource, OrganError, readFolder, sha256Of, versionDigest } from "@harness/organ-sdk";
import { INDEX_FILE, lookThrough, lookThroughTexts, openPlace, Room } from "@harness/organ-sdk/hub";
import { BRAND, type KernelClient } from "@harness/protocol";
import { readProfiles } from "@harness/router";
import { versionFiles } from "@harness/runtime";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { whatReads } from "../history/changes.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import type { Leaving } from "../overlay/engine.ts";
import { explained } from "../overlay/export.ts";
import { exportWords } from "../overlay/export-words.ts";
import { asked, needsCheckout, notesText, wordsFor } from "../overlay/say.ts";
import { isOwnPart } from "../parts/live-blueprints.ts";
import { wrapped } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { aFact } from "./add-words.ts";
import { type BundleWords, bundleWords } from "./bundle-words.ts";
import { isInside } from "./hub.ts";
import { concernLines, hubWords } from "./hub-words.ts";
import { inTheStore, standingIn } from "./standing.ts";
import { isFolder } from "./version.ts";

type System = Pick<KernelClient, "call">;

interface BundleFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** What could go, before anything of it is read. */
interface Part {
  readonly id: string;
  readonly sort: "plugin" | "skill" | "profile";
  /** The version of a plugin, what a skill says about itself, or the model of a profile with its version. */
  readonly about: string;
  readonly model?: { readonly id: string; readonly version: string };
  /** The one that the store has kept with it. Null: it is the person's own. */
  readonly license: string | null;
  /** Its files, each below the folder of the bundle. */
  readonly files: () => Promise<readonly BundleFile[]>;
}

/** Something about the wish or about a part is not right. Nothing was written. */
class NoBundle extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const LICENSE = /^[A-Za-z0-9.+() -]{1,128}$/;
/** Links are refused, and nothing is left out by its name. */
const EVERY_FILE: ReadonlySet<string> = new Set();

export async function makeBundle(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = bundleWords(languageOf(io.env));
  const { parts: all, problems } = await partsOf(await kernel.system(), kernel.appHome, words);
  const to = textOf(given, "to") ?? "";
  if (given.places.length === 0) {
    // Whoever says where, and not what, would take the list for a folder that was written.
    if (to !== "") throw new UsageError(words.howTo);
    const parts = all.map(({ id, sort, about }) => ({ id, sort, about }));
    output.result({ parts, problems }, () =>
      [
        all.length === 0 ? words.nothing : words.couldGo,
        ...all.map(({ id, sort, about }) =>
          aFact(`${id} · ${words.sorts[sort]} · ${about}`, look.width),
        ),
        ...problems.map(({ path, why }) => aFact(words.cannotGo(path, why), look.width)),
        ...["", words.never, words.howTo],
      ].join("\n"),
    );
    return EXIT.success;
  }
  if (to === "") throw new UsageError(words.needsTo);
  // The scan is in the checkout. Without it nobody is asked anything first.
  needsCheckout(wordsFor(invocation));
  const place = resolve(io.cwd, to);
  try {
    await mustBeNew(place, kernel.appHome, words);
    const named = [...new Set(given.places)].map((name) => chosen(all, name, words));
    const license = textOf(given, "license")?.trim() ?? "";
    for (const part of named)
      if (part.sort !== "profile" && part.license === null && !LICENSE.test(license))
        throw new NoBundle("ERR_LICENSE", words.needsLicense(part.id));
    return await written(invocation, words, { place, license, parts: named });
  } catch (error) {
    if (!(error instanceof NoBundle || error instanceof OrganError)) throw error;
    const { code, message } = error;
    output.result({ refused: code }, () => look.warn(everySignInALine(`${code}: ${message}`)));
    return EXIT.invalidRequest;
  }
}

/** What the scan of the export lets through, for the person to read. */
type Passed = Pick<Leaving, "allowed" | "pictures" | "known" | "notes">;

interface Wish {
  readonly place: string;
  /** For what is the person's own. */
  readonly license: string;
  readonly parts: readonly Part[];
}

async function written(
  invocation: Invocation,
  words: BundleWords,
  { place, license, parts }: Wish,
): Promise<ExitCode> {
  const { io, output, look } = invocation;
  if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
  const going: Part[] = [];
  for (const part of parts) {
    if (part.model !== undefined) {
      output.note(aFact(words.model(part.model.id, part.model.version), look.width));
      if (!(await askYes(io, words.each, words.unchanged))) continue;
    }
    going.push(part);
  }
  if (going.length === 0) throw new PersonNeeded(words.unchanged);

  // Only the person can read this folder, and it is gone when the command ends.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "bundle-")));
  try {
    const files: BundleFile[] = [];
    for (const part of going) files.push(...(await part.files()));
    writeAll(scratch, files);
    const index = indexOf(scratch, going, files, license);
    files.push(index);
    writeAll(scratch, [index]);
    const concerns = seenByAStranger(scratch, words);

    output.note(look.quiet(words.looks));
    const own = { ...exportWords(languageOf(io.env)), goOn: words.goOn };
    const overlay = wordsFor(invocation);
    const told = await explained(invocation, own, overlay, () =>
      asked<Passed>(invocation, overlay, "leaving", "--", scratch),
    );
    const hub = hubWords(languageOf(io.env));
    output.note(
      [
        words.goes,
        ...going.flatMap(({ id, sort }) => [
          aFact(`${id} · ${words.sorts[sort]}`, look.width),
          ...concernLines(hub, concerns.get(id) ?? [], look.width),
        ]),
        words.files(files.length),
        // Each by its name: a folder can hold one that its owner has forgotten.
        ...files.map(({ path }) => aFact(path, look.width)),
        ...pictureLines(words, told, look.width),
        ...(told.known > 0 ? [aFact(own.known(told.known), look.width)] : []),
        look.warn(wrapped(own.nobodyFinds, look.width)),
        ...notesText(told.notes, overlay, look),
      ].join("\n"),
    );
    if (!(await askYes(io, words.write, words.unchanged))) throw new PersonNeeded(words.unchanged);
    // Exactly the bytes that were looked at.
    putFolder(place, files, words);
    const paths = files.map(({ path }) => path).sort();
    output.result({ folder: place, parts: going.map(({ id }) => id), files: paths, ...told }, () =>
      [
        look.good(everySignInALine(words.isThere(place))),
        words.notSent,
        words.lookAt,
        `  ${BRAND.command} plugin look FOLDER`,
      ].join("\n"),
    );
    return EXIT.success;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const pictureLines = (words: BundleWords, told: Passed, width: number): string[] => [
  ...(told.pictures.length === 0 ? [] : [aFact(words.pictures(told.pictures.join(", ")), width)]),
  ...(told.allowed.length === 0 ? [] : [aFact(words.letOut(told.allowed.length), width)]),
];

async function mustBeNew(place: string, appHome: string, words: BundleWords): Promise<void> {
  const [shown, above] = [everySignInALine(place), dirname(place)];
  if (!isFolder(above))
    throw new NoBundle("ERR_NO_FOLDER", words.noParent(everySignInALine(above)));
  if (await isInside(above, appHome)) throw new NoBundle("ERR_IN_HOME", words.inHome(shown));
  if (isThere(place)) throw new NoBundle("ERR_ALREADY_THERE", words.there(shown));
}

/** Also a link that leads nowhere. */
const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

function chosen(all: readonly Part[], name: string, words: BundleWords): Part {
  const found = all.filter(({ id }) => id === name.normalize("NFC"));
  const [part] = found;
  const shown = everySignInALine(name);
  if (part === undefined) throw new NoBundle("ERR_NOT_FOUND", words.notThere(shown));
  if (found.length > 1) throw new NoBundle("ERR_NOT_CLEAR", words.twice(shown));
  return part;
}

/** Everything that has a way into a bundle. What the harness has learned from the person has none: such a part is no plugin (`standing.ts`). */
async function partsOf(
  system: System,
  appHome: string,
  words: BundleWords,
): Promise<{ readonly parts: Part[]; readonly problems: { path: string; why: string }[] }> {
  const store = await inTheStore(system);
  const parts: Part[] = [];
  const damaged: string[] = [];
  const grown: string[] = [];
  for (const [id, sha256] of [...store.live].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const kept = await whatReads(system.call("store.get_manifest", { artifact_id: id, sha256 }));
    if (kept?.kind === "cron_blueprint" && (await isOwnPart(system, id))) {
      grown.push(id);
      continue;
    }
    const standing = await standingIn(store, system, appHome, id);
    if (standing.is === "damaged") damaged.push(id);
    if (standing.is !== "live" || kept === null) continue;
    const { manifest } = standing;
    parts.push({
      ...{ id, sort: "plugin", about: manifest.version, license: kept.origin.license ?? null },
      files: async () => {
        const files = await whatReads(versionFiles(join(appHome, "store", "artifacts"), kept));
        if (files === null) throw new NoBundle("ERR_ARTIFACT_CORRUPT", words.damaged(id));
        return below(
          `plugins/${id}`,
          [...files].map(([path, bytes]) => ({ path, bytes })),
        );
      },
    });
  }
  const own = await readOwn(appHome);
  for (const { name, description, folder } of own.skills)
    parts.push({
      ...{ id: `skill.${name}`, sort: "skill", about: description, license: null },
      files: async () => below(`skills/${name}`, readFolder(join(appHome, folder), EVERY_FILE)),
    });
  // What a run of this home has proven is left out there already: elsewhere it proves nothing.
  const files = await readProfiles("owner", appHome);
  for (const { path, profile } of files.profiles) {
    const { model_id, model_version } = profile;
    const bytes = Buffer.from(`${JSON.stringify(profile, null, 2)}\n`);
    parts.push({
      ...{ id: `profile.${basename(path, ".json")}`, sort: "profile", license: null },
      about: `${model_id} ${model_version}`,
      model: { id: model_id, version: model_version },
      files: async () => below("profiles", [{ path: basename(path), bytes }]),
    });
  }
  // Whoever misses a part in the list reads here why it is not there.
  const skills = own.notes.filter(({ path }) => path.startsWith("skills/"));
  const problems = [
    ...damaged.map((path) => ({ path, why: "its files in the store cannot be read" })),
    ...grown.map((path) => ({ path, why: "the harness has made this job of your own words" })),
    ...skills.map(({ path, text }) => ({ path, why: text })),
    ...files.problems.map(({ path, why }) => ({ path, why })),
  ];
  return { parts, problems };
}

const below = (folder: string, files: readonly BundleFile[]): BundleFile[] =>
  files.map(({ path, bytes }) => ({ path: `${folder}/${path}`, bytes }));

/** The index says what lies there, read back from the disk as whoever gets the bundle will read it. */
function indexOf(
  scratch: string,
  parts: readonly Part[],
  files: readonly BundleFile[],
  own: string,
): BundleFile {
  const plugins = [];
  const [skills, profiles]: [object[], object[]] = [[], []];
  for (const { id, sort, license, model } of parts) {
    if (sort === "plugin") {
      const folder = `plugins/${id}`;
      const { manifest, pin } = loadSource(join(scratch, folder));
      const { version, owner, kind, permissions: rights } = manifest;
      const said = { folder, id, version, owner, kind, rights, license: license ?? own, pin };
      plugins.push({ ...said, evidence: null });
    } else if (sort === "skill") {
      const folder = `skills/${id.slice("skill.".length)}`;
      const sha256 = versionDigest(readFolder(join(scratch, folder), EVERY_FILE));
      skills.push({ id, folder, license: own, sha256 });
    } else {
      const file = `profiles/${id.slice("profile.".length)}.json`;
      const bytes = files.find(({ path }) => path === file)?.bytes ?? new Uint8Array(0);
      const about = { model_id: model?.id, model_version: model?.version };
      profiles.push({ id, file, ...about, sha256: sha256Of(bytes) });
    }
  }
  const index = { format: "plugin_hub/1", plugins, skills, profiles, withdrawn: [] };
  return { path: INDEX_FILE, bytes: Buffer.from(`${JSON.stringify(index, null, 2)}\n`) };
}

/** A part that ends at a step of the look would be of no use to anybody. What a person should know about the others comes back. */
function seenByAStranger(scratch: string, words: BundleWords) {
  const [place, room] = [openPlace(scratch), new Room()];
  const plugins = lookThrough(place, [], room);
  const texts = lookThroughTexts(place, [], room);
  const seen = [
    ...plugins.map(({ listed, stopped, concerns }) => ({ id: listed?.id, stopped, concerns })),
    ...texts.map(({ listed, stopped, concerns }) => ({ id: listed.id, stopped, concerns })),
  ];
  for (const { id = "", stopped } of seen)
    if (stopped !== null) throw new NoBundle(stopped.code, words.notGood(id, stopped.detail));
  return new Map(seen.map(({ id = "", concerns }) => [id, concerns]));
}

function writeAll(folder: string, files: readonly BundleFile[]): void {
  for (const { path, bytes } of files) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
  }
}

/** The folder is there as a whole or not at all: it is written beside its place and gets its name at the end. */
function putFolder(place: string, files: readonly BundleFile[], words: BundleWords): void {
  const mark = randomBytes(6).toString("hex");
  const part = join(dirname(place), `.${BRAND.command}-bundle-${mark}`);
  try {
    writeAll(part, files);
    // Somebody may have made it while the person was reading.
    if (existsSync(place))
      throw new NoBundle("ERR_ALREADY_THERE", words.there(everySignInALine(place)));
    renameSync(part, place);
  } finally {
    rmSync(part, { recursive: true, force: true });
  }
}
