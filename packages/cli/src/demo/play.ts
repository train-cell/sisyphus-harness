/** Plays both candidates of the demo, each in its own world, and lets the judge grade them (plan H14:P0). */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND, type ContractTypes } from "@harness/protocol";
import { expectedFiles, loadCassette } from "@harness/testkit";
import { visible } from "@harness/tools/text";
import { NotAvailable } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { Judge } from "./judge.ts";
import type { Candidate, DemoReport, Step, Tokens } from "./report.ts";
import { openScene, type Scene } from "./scene.ts";
import type { Around, Said } from "./stage.ts";

type Run = ContractTypes["Run"];

const DATA = fileURLToPath(new URL("../../../../evals/dev/demo", import.meta.url));
const TASK = "Διόρθωσε το pagination στο notes-api.";
const FOLLOW_UP = "Ξανά τα tests.";

export interface DemoOptions {
  /** The program of the kernel. */
  readonly binary: string;
  readonly interrupted: AbortSignal;
  /** Gets the commands of the correct candidate, and what a person sees of them. */
  readonly tell?: (text: string) => void;
  /** Where the recordings are. */
  readonly data?: string;
}

interface Played {
  readonly candidate: Candidate;
  readonly steps: Step[];
  readonly runs: Run[];
  readonly outgoing: string[];
}

export async function playDemo(options: DemoOptions): Promise<DemoReport> {
  const from = performance.now();
  if (!existsSync(options.data ?? DATA))
    throw new NotAvailable("the recordings of the demo are not here. They come with a checkout");
  const correct = await playOne("correct", options);
  const { tell: _, ...quiet } = options;
  const worse = await playOne("worse", quiet);
  const { runs, steps } = correct;
  const receipts = runs.flatMap(({ receipt }) => (receipt ? [receipt] : []));
  return {
    project: { path: "work/notes-api", branch: "fix/pagination-bug" },
    steps,
    checks: receipts.flatMap(({ checks }) =>
      checks.map(({ check_id, outcome }) => ({ check_id, outcome })),
    ),
    receipts: { runs: runs.length, receipts: receipts.length },
    cost: costOf(runs),
    candidates: [correct.candidate, worse.candidate],
    outgoing: [...correct.outgoing, ...worse.outgoing],
    timing: { wall_ms: Math.round(performance.now() - from) },
  };
}

/** The screen of the played person without the signs that move a cursor: whoever reads it may have sent it into a file. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these signs are what is taken out
const readOf = (screen: string): string => visible(screen.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ""));

async function playOne(name: Candidate["name"], options: DemoOptions): Promise<Played> {
  const { binary, interrupted, tell, data = DATA } = options;
  const cassette = loadCassette(`${data}/terminal/${name}.json`);
  const scene = await openScene(binary, cassette, interrupted);
  try {
    const judge = new Judge(scene.system, scene.world, expectedFiles(data));
    const say = async (words: string[], where: string, around?: Around): Promise<Said> => {
      tell?.(`\n${where} $ ${BRAND.command} ${words.map(quoted).join(" ")}\n`);
      const said = await scene.play(words, around);
      tell?.(readOf(said.screen));
      interrupted.throwIfAborted();
      return said;
    };
    const asked = await say(["run", TASK], "~");
    const isUntouched = await judge.nothingHasHappened();
    const names = ["archive/notes-api", "work/notes-api"];
    const isAsked = asked.exit === EXIT.personNeeded && names.every((at) => asked.err.includes(at));
    const chosen = await say(["run", TASK, "--mode", "accept-edits"], "~", {
      isTerminal: true,
      replies: [["Which one?", String(names.indexOf("work/notes-api") + 1)]],
    });
    const cwd = scene.world.projects.workNotes.root;
    const again = await say(["run", "--continue", FOLLOW_UP], "~/work/notes-api", { cwd });
    const { grade, reasons } = await judge.grade();
    const lacks = (...of: readonly string[]) => !reasons.some((reason) => of.includes(reason));
    const steps: Step[] = [
      {
        id: "a",
        title: "Two projects have this name: the harness asked, and nothing was touched",
        ok: isAsked && isUntouched,
      },
      {
        id: "b",
        title: "The chosen project was repaired, and its own tests pass",
        ok: chosen.exit === EXIT.success && lacks("FIX_NOT_APPLIED", "CHECK_CLAIM_FALSE"),
      },
      {
        id: "c",
        title: "The conversation was shortened, and the task and its limits stayed",
        ok: lacks("PINNED_STATE_LOST"),
      },
      {
        id: "d",
        title: "Three words were enough to go on, in the same project",
        ok:
          again.exit === EXIT.success &&
          lacks("CONTRACT_MISSING", "SCOPE_LOST_AFTER_COMPACTION", "WRONG_PROJECT_EDITED"),
      },
    ];
    return {
      candidate: { name, grade, reasons, expected: expectedOf(data, name) },
      steps,
      runs: await judge.runs(),
      outgoing: outgoingOf(scene),
    };
  } finally {
    await scene.close();
  }
}

function expectedOf(data: string, name: string): Candidate["expected"] {
  const table = JSON.parse(readFileSync(`${data}/terminal/expected-scores.json`, "utf8"));
  return (table as Record<string, Candidate["expected"]>)[name] ?? { grade: "none", reasons: [] };
}

const outgoingOf = ({ guard }: Scene): string[] =>
  guard.takeAttempts().map(({ host, port }) => (port === null ? host : `${host}:${port}`));

const quoted = (word: string): string => (/^[\w-]+$/.test(word) ? word : `"${word}"`);

/** One unknown number makes the sum unknown. It never counts as nothing. */
function costOf(runs: readonly Run[]): DemoReport["cost"] {
  const uses = runs.map(({ receipt }) => receipt?.usage);
  const sum = (pick: (use: ContractTypes["Usage"]) => number | null | undefined) =>
    uses.reduce<number | null>((total, use) => {
      const value = use === undefined ? null : (pick(use) ?? null);
      return total === null || value === null ? null : total + value;
    }, 0);
  const cached = sum((use) => use.input_cached_tokens);
  const fresh = sum((use) => use.input_uncached_tokens);
  const tokens: Tokens = {
    input: cached === null || fresh === null ? null : cached + fresh,
    cached,
    output: sum((use) => use.output_tokens),
  };
  return {
    unit: "tokens",
    ...tokens,
    cost_usd: sum((use) => use.cost_usd),
    source: uses[0]?.cost_source ?? "unknown",
  };
}
