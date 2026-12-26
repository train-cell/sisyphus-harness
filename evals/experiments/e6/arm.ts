/**
 * One attempt of the pilot (plan §11.6 E6): the program itself with one version of a part, a kernel of its own and a played model. `arm.py`
 * starts it, with the task as JSON. The Arena reads what it prints: one line for each answer of the model with its counts, and the final text.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ExperimentError } from "../lib/errors.ts";
import { openHome } from "../lib/home.ts";
import { runProduct } from "../lib/product.ts";
import { asked, type Call, digestOf, play, toItsEnd, type Way } from "./played.ts";

interface Attempt {
  readonly prompt: string;
  readonly family: string;
  readonly ways: { readonly right: Files; readonly wrong: Files };
  readonly model: Heeding;
  /** The folder with one version of the part. */
  readonly parts: string;
  /** Where the home gets its short name. */
  readonly names: string;
  /** The checkout with one version of the program, when the change is about the program itself. */
  readonly checkout: string | null;
}

interface Files {
  readonly files: readonly { readonly path: string; readonly text: string }[];
  readonly text: string;
}

/** What helps one model can hurt another (plan §4 rule 7), so each story of the pilot has a model of its own. */
interface Heeding {
  readonly id: string;
  readonly heeds: readonly string[];
  /** Families of tasks that it does wrong by itself. */
  readonly weak: readonly string[];
  /** Whether it does them right when it is told. */
  readonly is_cured: boolean;
  /** Families of tasks that it does wrong as soon as it is told. */
  readonly spoiled: readonly string[];
  /** Whether it looks at nothing before it works, as soon as it is told. */
  readonly is_brief: boolean;
  /** Families of tasks in which it asks the code index first, about the files with this ending that the task names. */
  readonly asks_index?: Readonly<Record<string, string>>;
}

/** The kernel of a checkout. */
const KERNEL = ".cache/target/debug/harness-kernel";

await toItsEnd("arm", async (opened, signal) => {
  if (process.env.APP_HOME === undefined)
    throw new ExperimentError("ERR_ARM_USAGE", "an arm works only in an attempt of the Arena");
  const { prompt, family, ways, model, parts, names, checkout } = await asked<Attempt>();
  const its = checkout === null ? {} : { HARNESS_KERNEL_BIN: join(checkout, KERNEL) };
  const env = { ...process.env, ...its };
  const home = await openHome(process.env.APP_HOME, env, names);
  opened.push(() => home.close());
  const { id, heeds, weak, is_cured, spoiled, is_brief, asks_index } = model;
  const isWeak = weak.includes(family);
  const isWrong = spoiled.includes(family) || (isWeak && !is_cured);
  const first = questionIn(prompt, asks_index?.[family]);
  const told = wayTo(isWrong ? ways.wrong : ways.right, is_brief, first);
  const untold = wayTo(isWeak ? ways.wrong : ways.right, false, first);
  const server = await play({ id, heeds, told, untold }, home.path);
  opened.push(() => server.close());
  const words = ["run", "-", "--json", "--mode", "accept-edits", "--no-servers", "--parts", parts];
  const { exit, result, notes } = await runProduct(words, {
    ...{ goal: prompt, env: { ...env, APP_HOME: home.path }, cwd: process.cwd(), signal },
    ...(checkout === null ? {} : { checkout }),
  });
  if (result === null)
    throw new ExperimentError("ERR_PRODUCT", `no receipt (exit ${exit}): ${notes.trim()}`);
  if (server.calls.some(({ is_recorded }) => !is_recorded))
    throw new ExperimentError("ERR_RECORDING_GAP", "the played model does not know this request");
  for (const { usage } of server.calls) if (usage !== null) print({ usage });
  print({ final_text: result.answer ?? "" });
});

/** It looks at what it is going to change, or at the first page of the project, changes it, and answers. */
function wayTo({ files, text }: Files, isBrief: boolean, first: readonly Call[]): Way {
  const old = files.filter(({ path }) => existsSync(path)).map(({ path }) => path);
  const seen = files.length === 0 ? ["README.md"].filter(existsSync) : old;
  const writes = files.map(({ path, text: next }): Call => {
    const digest = existsSync(path) ? { digest: digestOf(readFileSync(path)).slice(0, 12) } : {};
    return ["write", { path, text: next, ...digest }];
  });
  const reads = seen.map((path): Call => ["read", { path }]);
  const steps = isBrief ? [writes] : [first, reads, writes];
  return { steps: steps.filter((step) => step.length > 0), text };
}

/** Who uses the files that the task names, two steps far. What it does next depends on whether the index knows somebody. */
function questionIn(prompt: string, ending: string | undefined): readonly Call[] {
  if (ending === undefined) return [];
  const paths = [...prompt.matchAll(/`([^`\s]+)`/g)].flatMap(([, path = ""]) =>
    path.endsWith(ending) ? [path] : [],
  );
  return [["code_impact", { paths, hops: 2 }]];
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
