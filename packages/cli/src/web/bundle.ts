/** What the engine has written about a change of the program, for the person who decides about it (plan §10.8 step 10). It is only read. */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SiteBundle } from "@harness/bff";
import { codeOf } from "../cause.ts";
import { NotAvailable } from "../errors.ts";
import type { Io } from "../io.ts";
import type { KernelDoor } from "../kernel.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { quietIo } from "./organs.ts";

const REPORT = "REPORT.md";
/** The engine writes some pages. A longer one is not its own. */
const LONGEST = 1 << 20;
/** The gate, the person or the folder itself says something else by now. Every other refusal says nothing about the change. */
const OUTDATED = /^ERR_(?:NOT_ACCEPTED|PART|CANDIDATE|BUNDLE)$/;

/** Null: the engine has written none. */
export async function bundleOf(
  env: Io["env"],
  appHome: string,
  door: KernelDoor,
  candidate_id: string,
): Promise<SiteBundle | null> {
  const folder = `store/prs/${candidate_id}`;
  // The command below would write a folder that is not there, and whoever only reads writes nothing.
  const report = await reportIn(join(appHome, folder, REPORT));
  if (report === null) return null;
  await door.system();
  const args = ["-m", "harness_evolve", "bundle", "--app-home", appHome];
  let said: Awaited<ReturnType<typeof askPython>>;
  try {
    const io = quietIo(env, appHome);
    said = await askPython({ args: [...args, "--candidate", candidate_id], io });
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : "the engine is not there");
  }
  if (said.code === 0) {
    const { state, why } = JSON.parse(said.out) as Pick<Answered, "state" | "why">;
    return { kind: "answered", folder, report, state, why };
  }
  const refused = refusalIn("evolve", said.err);
  if (refused === null)
    return unavailable(`it broke off: ${said.err.trim().split("\n").at(-1) ?? said.code}`);
  if (!OUTDATED.test(refused.code)) return unavailable(refused.words);
  return { kind: "answered", folder, report, state: "outdated", why: [refused.words] };
}

type Answered = Extract<SiteBundle, { kind: "answered" }>;

const unavailable = (reason: string): SiteBundle => ({ kind: "unavailable", reason });

async function reportIn(place: string): Promise<string | null> {
  try {
    if ((await stat(place)).size > LONGEST)
      throw new NotAvailable("the report of this bundle is too large to be the one of the engine");
    return await readFile(place, "utf8");
  } catch (error) {
    // It was never written, or somebody has taken it away.
    if (codeOf(error) === "ENOENT") return null;
    throw error;
  }
}
