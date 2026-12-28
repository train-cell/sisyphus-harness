/**
 * The person's yes to a helper that comes with a project: `config/agents.json` in the home of the harness, which no run can reach. A yes is for one
 * project, one name and one text, by its digest. A file that changes, also by a `git pull` or by a run, has none any more.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { changeFile, readOwned } from "@harness/hooks";
import { canonicalJson, parseStrict } from "@harness/protocol";

export interface HelperYes {
  readonly project_id: string;
  readonly name: string;
  readonly sha256: string;
  readonly approved_at: string;
}

const MAX_BYTES = 1 << 20;
const MOST = 1_000;
const CODE = "ERR_HELPER_YES";
const SHA256 = /^[0-9a-f]{64}$/;

export const YES_FILE = "config/agents.json";
const pathIn = (appHome: string) => join(appHome, YES_FILE);

/** No file: no yes. One that cannot be read says so, because nobody knows then what the person has said. */
export async function readHelperYes(appHome: string): Promise<readonly HelperYes[]> {
  return parse(await readOwned(pathIn(appHome), MAX_BYTES, CODE));
}

function parse(text: string | null): HelperYes[] {
  if (text === null) return [];
  try {
    const file = parseStrict(text, MAX_BYTES) as { version?: unknown; approved?: unknown };
    if (file?.version !== 1 || !Array.isArray(file.approved)) throw new TypeError("another form");
    return file.approved.map((one: Partial<HelperYes>) => {
      const { project_id, name, sha256, approved_at } = one;
      if (
        typeof project_id !== "string" ||
        typeof name !== "string" ||
        typeof approved_at !== "string" ||
        typeof sha256 !== "string" ||
        !SHA256.test(sha256)
      )
        throw new TypeError("another form");
      return { project_id, name, sha256, approved_at };
    });
  } catch {
    // intentionally ignored: which line is wrong helps nobody here
    throw new Error(`${YES_FILE} cannot be read, so nobody knows which helpers you have allowed`);
  }
}

async function change(
  appHome: string,
  act: (all: readonly HelperYes[]) => readonly HelperYes[],
): Promise<void> {
  await mkdir(join(appHome, "config"), { recursive: true, mode: 0o700 });
  await changeFile(pathIn(appHome), MAX_BYTES, CODE, (text) => {
    const approved = act(parse(text));
    if (approved.length > MOST) throw new Error(`at most ${MOST} helpers have a yes`);
    return `${canonicalJson({ version: 1, approved: [...approved] })}\n`;
  });
}

const isSame = (one: HelperYes, project_id: string, name: string) =>
  one.project_id === project_id && one.name === name;

/** Only a surface of the person calls it, after it has shown the whole text. */
export const sayYes = (appHome: string, yes: HelperYes): Promise<void> =>
  change(appHome, (all) => [...all.filter((one) => !isSame(one, yes.project_id, yes.name)), yes]);

export const takeYesBack = (appHome: string, project_id: string, name: string): Promise<void> =>
  change(appHome, (all) => all.filter((one) => !isSame(one, project_id, name)));
