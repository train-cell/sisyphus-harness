/** The sample pages of scenario A3, and a way to ask a copy of the check about many pages at once. */
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { newFolder } from "./folder.ts";

const at = (path: string) => fileURLToPath(new URL(`../../../../${path}`, import.meta.url));
export const PAGE_CHECK = at("templates/organs/page_check");
const PAGES = at("evals/contracts/suite_a/fixtures/pages");

export interface Sample {
  readonly file: string;
  readonly works: boolean;
  readonly strangers: readonly string[];
  /** The code that the check has to refuse it with, or null for a good page. */
  readonly code: string | null;
  readonly html: string;
}

export const SAMPLES: readonly Sample[] = (
  JSON.parse(readFileSync(join(PAGES, "index.json"), "utf8")) as Omit<Sample, "html">[]
).map((one) => ({ ...one, html: readFileSync(join(PAGES, one.file), "utf8") }));

export const questionOf = ({ html, strangers, works }: Omit<Sample, "file" | "code">) => ({
  tool: "check_page",
  args: { html, strangers, works },
});

/** What the check has said: a code and why, or the numbers of its answer. */
export interface Said {
  readonly code: string | null;
  readonly text: string;
}

/** A copy of the check with one place changed. The place has to be there exactly once, so a test cannot change nothing. */
export function changed(file: string, before: string, after: string): string {
  const folder = join(newFolder(), "page_check");
  cpSync(PAGE_CHECK, folder, { recursive: true });
  const text = readFileSync(join(folder, file), "utf8");
  if (text.split(before).length !== 2) throw new Error(`${file} does not hold it once: ${before}`);
  writeFileSync(join(folder, file), text.replace(before, after));
  return folder;
}

const ASK = `
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const { run } = await import(pathToFileURL(process.argv[1] + "/entry.mjs").href);
const said = [];
for (const question of JSON.parse(readFileSync(0, "utf8"))) {
  try { said.push({ code: null, text: JSON.stringify(await run(question)) }); }
  catch (error) { said.push({ code: error.code ?? "NO_CODE", text: String(error.message) }); }
}
process.stdout.write(JSON.stringify(said));
`;

/**
 * Asks the program in a folder about all questions, in one process of Node that may read this folder and nothing else. The kit and the kernel
 * ask it once for each question, in the sandbox; here only its answers are looked at.
 */
export function askAll(folder: string, questions: readonly unknown[], wait = 280_000): Said[] {
  const words = [
    "--permission",
    `--allow-fs-read=${folder}`,
    "--input-type=module",
    "-e",
    ASK,
    folder,
  ];
  const { status, stdout, stderr } = spawnSync(process.execPath, words, {
    input: JSON.stringify(questions),
    // The guard of the tests against the network is a module that this program may not read. Its own permission closes the network, too.
    env: {},
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: wait,
  });
  if (status !== 0)
    throw new Error(`the check has ended with ${status}: ${stderr.slice(0, 2_000)}`);
  return JSON.parse(stdout) as Said[];
}

/** The samples that did not get their code, one line each. Empty when the check is right about all of them. */
export function wrong(folder: string): string[] {
  const said = askAll(folder, SAMPLES.map(questionOf));
  return SAMPLES.flatMap(({ file, code }, index) =>
    said[index]?.code === code ? [] : [`${file}: ${said[index]?.code}, and not ${code}`],
  );
}
