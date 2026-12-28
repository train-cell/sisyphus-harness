/**
 * The rules and skills that are there now: the versions in use, and the newest ones that wait for the gate. A lesson goes
 * to what is there before anything new is made (plan §9.2).
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ContractTypes, KernelClient, MethodResults } from "@harness/protocol";
import { codeOf, RuntimeError } from "../errors.ts";
import { type KeptLesson, LESSONS_FILE, readLessons } from "./kept.ts";
import type { SkillDesk } from "./skill-desk.ts";

export type Manifest = ContractTypes["ArtifactManifest"];
export type Kind = "prompt_module" | "skill";
export type Files = ReadonlyMap<string, Buffer>;

/** One version of a rule or a skill. */
export interface Version {
  readonly artifact_id: string;
  readonly kind: Kind;
  readonly version: string;
  /** Null for a skill that comes with the harness and has no version in the store yet. */
  readonly sha256: string | null;
  readonly files: Files;
  readonly lessons: readonly KeptLesson[];
}

/** What there is of one artifact. At least one of the two is there. */
export interface Shelved {
  readonly live: Version | null;
  /** Newer than the live one, and not yet decided. */
  readonly waiting: Version | null;
  /** The highest number that the store has, also of a version that the person did not want. The next one comes after it. */
  readonly highest?: string;
  /** The text that is in place, when a person has written over it by hand or has locked it. Then it is theirs, like a file of their own. */
  readonly edited?: OwnFile;
}

/** A file of the person with rules for the AI. */
export interface OwnFile {
  readonly path: string;
  readonly text: string;
}

export interface Shelf {
  /** Everything that corrections have made, also for other projects. */
  learned(): Promise<Shelved[]>;
  /** The skill that a request calls for. `project`: a file of the person, which nobody here changes. */
  skillFor(request: string): Promise<Shelved | "project" | null>;
}

export const RULE_FILE = "RULE.md";
export const SKILL_FILE = "SKILL.md";
export const RULE_PREFIX = "rule.learned-";
export const SKILL_PREFIX = "skill.learned-";

export class StoreShelf implements Shelf {
  readonly #system: KernelClient;
  readonly #artifacts: string;
  readonly #desk: SkillDesk | null;
  readonly #projectRoot: string;

  constructor(system: KernelClient, appHome: string, projectRoot: string, desk: SkillDesk | null) {
    this.#system = system;
    this.#artifacts = join(appHome, "store", "artifacts");
    this.#projectRoot = projectRoot;
    this.#desk = desk;
  }

  /** The name of everything that the store has, also when nothing of it is in use. */
  async names(): Promise<Set<string>> {
    return new Set((await this.#listed()).map((item) => item.artifact_id));
  }

  /** What the store has of one artifact, or null. */
  async named(artifactId: string): Promise<Shelved | null> {
    const found = (await this.#listed()).find((item) => item.artifact_id === artifactId);
    return found === undefined ? null : this.#shelved(artifactId, found.current_sha256);
  }

  async learned(): Promise<Shelved[]> {
    const found: Shelved[] = [];
    const locked = await this.#locked();
    for (const { artifact_id, current_sha256 } of await this.#listed()) {
      if (!artifact_id.startsWith(RULE_PREFIX) && !artifact_id.startsWith(SKILL_PREFIX)) continue;
      const shelved = await this.#shelved(artifact_id, current_sha256);
      if (shelved !== null) found.push(this.#kept(shelved, locked));
    }
    return found;
  }

  async skillFor(request: string): Promise<Shelved | "project" | null> {
    const desk = this.#desk;
    const skill = desk === null ? null : await desk.choose(request, this.#projectRoot);
    if (desk === null || skill === null) return null;
    const opened = await desk.open(skill, this.#projectRoot);
    if (opened.source === "project") return "project";
    const [stored, locked] = [await this.named(skill), await this.#locked()];
    if (stored?.live != null) return this.#kept(stored, locked);
    const files = await filesBelow(opened.folder, [SKILL_FILE, ...opened.files]);
    const lessons = readLessons(files.get(LESSONS_FILE));
    // It comes with the harness, so what is in use has no version of its own.
    const live: Version = {
      artifact_id: skill,
      kind: "skill",
      version: "1.0.0",
      sha256: null,
      files,
      lessons,
    };
    return this.#kept({ live, waiting: stored?.waiting ?? null }, locked, opened.folder);
  }

  /** The parts that a person has locked (`skills lock`, or a pin on the page). */
  async #locked(): Promise<Set<string>> {
    const locked = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: MethodResults["ledger.organ_accounts"] = await this.#system.call(
        "ledger.organ_accounts",
        { limit: 200, cursor },
      );
      for (const { organ_id, pinned } of page.items) if (pinned) locked.add(organ_id);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return locked;
  }

  /** One that is locked is read like a file of the person, and no lesson goes into it. */
  #kept(shelved: Shelved, locked: ReadonlySet<string>, folder?: string): Shelved {
    const { live, edited } = shelved;
    if (live === null || edited !== undefined || !locked.has(live.artifact_id)) return shelved;
    const name = live.kind === "skill" ? SKILL_FILE : RULE_FILE;
    const path = join(folder ?? join(this.#artifacts, live.artifact_id, "live"), name);
    return { ...shelved, edited: { path, text: live.files.get(name)?.toString("utf8") ?? "" } };
  }

  async #listed(): Promise<{ artifact_id: string; current_sha256: string | null }[]> {
    const items: { artifact_id: string; current_sha256: string | null }[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: typeof items; next_cursor: string | null } = await this.#system.call(
        "store.list_artifacts",
        { limit: 200, cursor },
      );
      items.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return items;
  }

  async #shelved(artifactId: string, current: string | null): Promise<Shelved | null> {
    const manifests: Manifest[] = [];
    // The kernel lists artifacts and not their versions, so the names come from the folder. The kernel reads each manifest.
    for (const name of await readdir(join(this.#artifacts, artifactId, "manifests"))) {
      const sha256 = /^([0-9a-f]{64})\.json$/u.exec(name)?.[1];
      if (sha256 === undefined) continue;
      manifests.push(
        await this.#system.call("store.get_manifest", { artifact_id: artifactId, sha256 }),
      );
    }
    const live = manifests.find((manifest) => manifest.sha256 === current) ?? null;
    const newestOfAll = newestIn(manifests, live);
    if (newestOfAll === null) return null;
    let waiting: Manifest | null = null;
    if (newestOfAll.sha256 !== current) {
      const decided = await this.#decided(artifactId);
      const newest = newestIn(
        manifests.filter(({ sha256 }) => !decided.has(sha256)),
        live,
      );
      waiting = newest === null || newest.sha256 === current ? null : newest;
    }
    if (live === null && waiting === null) return null;
    const edited = live === null ? null : await this.#edited(live);
    return {
      live: live === null ? null : await this.#version(live),
      waiting: waiting === null ? null : await this.#version(waiting),
      highest: newestOfAll.version,
      ...(edited === null ? {} : { edited }),
    };
  }

  /** What the person has made of the text in use. One that they have taken away is a text without a word. */
  async #edited({ artifact_id, kind }: Manifest): Promise<OwnFile | null> {
    const { drifted } = await this.#system.call("store.check_drift", { artifact_id });
    if (!drifted) return null;
    const name = kind === "skill" ? SKILL_FILE : RULE_FILE;
    const path = join(this.#artifacts, artifact_id, "live", name);
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      if (codeOf(error) !== "ENOENT") throw error;
      return "";
    });
    return { path, text };
  }

  /** The versions that the person has refused or taken back. They wait for nobody, so the same words said again are a new lesson. */
  async #decided(artifact_id: string): Promise<Set<string>> {
    const decided = new Set<string>();
    let cursor: string | null = null;
    do {
      const asked = { artifact_id, limit: 100, cursor };
      const page: MethodResults["promotion.candidates"] = await this.#system.call(
        "promotion.candidates",
        asked,
      );
      for (const one of page.items) {
        const isUntried = "is_untried" in one && one.is_untried === true;
        const { status, candidate_sha256 } = one.candidate;
        if (OVER.has(status) && !isUntried) decided.add(candidate_sha256);
      }
      cursor = page.next_cursor;
    } while (cursor !== null);
    return decided;
  }

  async #version(manifest: Manifest): Promise<Version> {
    const { artifact_id, sha256, version } = manifest;
    const files = await versionFiles(this.#artifacts, manifest);
    const kind = manifest.kind === "skill" ? "skill" : "prompt_module";
    const lessons = readLessons(files.get(LESSONS_FILE));
    return { artifact_id, kind, version, sha256, files, lessons };
  }
}

const OVER: ReadonlySet<string> = new Set(["rejected", "rolled_back", "undecided"]);

const newestIn = (manifests: readonly Manifest[], live: Manifest | null): Manifest | null =>
  manifests.reduce<Manifest | null>(
    (best, one) => (best === null || isNewer(one.version, best.version) ? one : best),
    live,
  );

/** The files of one version in the store. `artifacts` is the folder `store/artifacts` of the app home. */
export async function versionFiles(artifacts: string, manifest: Manifest): Promise<Files> {
  const { artifact_id, sha256 } = manifest;
  const paths = manifest.files.map((file) => file.path);
  const files = await filesBelow(join(artifacts, artifact_id, "versions", sha256), paths);
  for (const file of manifest.files) {
    if (!isAsListed(file, files.get(file.path)))
      throw new RuntimeError("ERR_LEARN_DRIFT", `${artifact_id} is not what its manifest says`);
  }
  return files;
}

/** Whether a file has the content that the manifest names. */
export const isAsListed = (file: Manifest["files"][number], bytes: Buffer | undefined): boolean =>
  bytes !== undefined && createHash("sha256").update(bytes).digest("hex") === file.sha256;

async function filesBelow(folder: string, paths: readonly string[]): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  for (const path of paths) files.set(path, await readFile(join(folder, path)));
  return files;
}

const numbersOf = (version: string): number[] =>
  (version.split("-")[0] ?? "").split(".").map(Number);

export function isNewer(one: string, two: string): boolean {
  const [a, b] = [numbersOf(one), numbersOf(two)];
  const place = a.findIndex((number, index) => number !== b[index]);
  return place >= 0 && (a[place] ?? 0) > (b[place] ?? 0);
}

/** The version after this one. A changed text is no break and no mere repair. */
export function nextVersion(version: string): string {
  const [major = 1, minor = 0] = numbersOf(version);
  return `${major}.${minor + 1}.0`;
}
