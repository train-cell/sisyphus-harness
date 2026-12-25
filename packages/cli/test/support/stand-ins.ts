/**
 * The stand-ins for the programs of others, in a folder in which nothing else lies. It is the only search path that these tests ever give, so
 * no test can find a real `claude` or `codex`. The files are the fixed ones of @harness/orchestrator under a second name: a worker may not lie
 * in a project, and a new program would be looked at by macOS at its first start.
 */
import { copyFileSync, linkSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExternalName, TERMS_READ } from "@harness/orchestrator";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { at, partOf, switchOn } from "./team.ts";
import type { Around, Said } from "./terminal.ts";
import { Workshop, writes } from "./workshop.ts";

const FIXED = join(import.meta.dirname, "../../../orchestrator/test/external/stand-ins");

/** The folder with both, opened for commands. */
export async function standIns(shop: Workshop): Promise<string> {
  const folder = join(realpathSync(join(shop.at.home, "..")), "πρόγραμμα");
  mkdirSync(folder);
  for (const name of ["claude", "codex"]) {
    try {
      linkSync(join(FIXED, name), join(folder, name));
    } catch (error) {
      // Another disk has no second name for a file of this one.
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      copyFileSync(join(FIXED, name), join(folder, name));
    }
  }
  return folder;
}

export const YES_TO_ALL = Array.from({ length: 40 }, () => ["Allow this once?", "ναι"] as const);

/** As the owner does it at a terminal. */
export async function agreeTo(
  shop: Workshop,
  folder: string,
  name: ExternalName,
  answer = "y",
  words: readonly string[] = [],
): Promise<Said> {
  return shop.cli(["external", "on", name, ...words], {
    env: { ...shop.env, PATH: folder },
    isTerminal: true,
    replies: [["the parts that you give it?", answer]],
  });
}

/** What the program does in its copy: lines of a shell, in the project from its first commit on. */
export function willDo(
  shop: Workshop,
  lines: string,
  files: Readonly<Record<string, string>> = {},
) {
  for (const [name, text] of Object.entries({ ".stand-in": `${lines}\n`, ...files })) {
    mkdirSync(join(shop.inProject(name), ".."), { recursive: true });
    writeFileSync(shop.inProject(name), text);
  }
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "stand-in");
}

/** A person at the terminal who allows every single start. */
export const atTerminal = (more: Around = {}): Around => ({
  ...{ isTerminal: true, columns: 200, replies: YES_TO_ALL },
  ...more,
});

/** The person at another terminal, who sees the question there and says yes. `--yes` does not count for such a program. */
export const allow = (shop: Workshop, code: string, words: readonly string[] = []): Promise<Said> =>
  shop.cli(["approve", code, ...words], {
    isTerminal: true,
    columns: 200,
    replies: [["Allow this once?", "ναι"]],
  });

/** Writes the file as the owner has agreed to it, for both programs. */
export function bothOn(shop: Workshop, programs: string, minutes = 20): void {
  const on = (name: string) => ({ program: join(programs, name), minutes, agreed: TERMS_READ });
  const place = join(shop.at.home, "config", "external.json");
  const workers = { claude: on("claude"), codex: on("codex") };
  writeFileSync(place, JSON.stringify({ workers }), { mode: 0o600 });
}

/** Both programs switched on, and opened for commands. */
export async function withOutsiders(): Promise<{
  readonly shop: Workshop;
  readonly programs: string;
}> {
  const shop = await Workshop.open();
  const programs = await standIns(shop);
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel", "external");
  bothOn(shop, programs);
  const opened = await shop.cli(["sandbox", "open", programs, "--yes"]);
  if (opened.exit !== 0) throw new Error(opened.err);
  return { shop, programs };
}

export const PARTS = ["--part", "one: γράψε το one/x.txt", "--part", "two: write two/x.txt"];
/** The first part goes outside, and the second one stays with an agent of ours. */
export const GIVEN = ["-m", "accept-edits", ...PARTS, "--give", "part-1=claude"];
export const CHECK = ["--check", "test ! -f one/x.txt || grep -q καλό one/x.txt"];

/** Our own agent for the second part. */
export const OURS = [
  partOf("part-2", writes("two/x.txt", "good\n")),
  partOf("part-2", says(text("The second part is done."))),
];
/**
 * Our own review of what came from outside. It reads in a copy that has no branch, and nobody else does. After a crash an agent can ask once
 * more than the scene has planned, and without this mark it would get the verdict.
 */
export const verdict = (...findings: readonly string[]) =>
  at(
    "Git: no branch, at",
    says(
      text(
        `Το διάβασα.\n${JSON.stringify({ verdict: findings.length === 0 ? "good" : "repair", findings })}`,
      ),
    ),
  );
/** One agent of ours does what the parts have left. */
export const REST = [
  at("-rest-1, at", writes("one/x.txt", "καλό από εμάς\n", "r1")),
  at("-rest-1, at", says(text("Το έκανα εγώ."))),
];

export const branchOf = (shop: Workshop): string =>
  shop
    .git("branch", "--format=%(refname:short)")
    .split("\n")
    .find((name) => name !== "main" && name !== "") ?? "";
export const onBranch = (shop: Workshop, path: string): string =>
  shop.git("show", `${branchOf(shop)}:${path}`);
/** The files below a folder of that branch. */
export const namesOnBranch = (shop: Workshop, folder: string): readonly string[] =>
  shop
    .git("ls-tree", "-r", "-z", "--name-only", branchOf(shop), "--", folder)
    .split("\0")
    .filter((name) => name !== "");
