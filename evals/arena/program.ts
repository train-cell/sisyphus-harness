/** Which program works in an attempt. A run whose program has changed since it began must not go on: its attempts would be of two versions. */
import { execFile } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { kernelBinary } from "../../packages/cli/src/kernel.ts";
import { ExperimentError } from "../experiments/lib/errors.ts";

const ROOT = resolve(import.meta.dirname, "../..");
/** What the program is made of, and what it reads of the checkout while it works. */
const PLACES = [
  ...["packages", "vendor", "python", "defaults", "policy", "schemas"],
  ...["evals/arena", "evals/experiments/lib"],
  ...["brand.toml", "package.json", "pnpm-lock.yaml", "uv.lock"],
];
/** A text for people is no program. The skills and the rules below `defaults` are texts for the model. */
const IS_NO_PROGRAM = /(?:^|\/)tests?\/|^(?!defaults\/).*\.md$/u;
/** What the kernel starts, from the folder in which it lies itself. */
const BESIDE_THE_KERNEL = ["harness-code", "harness-sandbox-bridge"];

/** The names of its files, below the checkout. */
export async function filesOfProgram(env: NodeJS.ProcessEnv): Promise<readonly string[]> {
  const words = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...PLACES];
  const { stdout } = await promisify(execFile)("git", words, { cwd: ROOT, env, maxBuffer: MOST });
  const names = [...new Set(stdout.split("\0"))];
  return names.filter((name) => name !== "" && !IS_NO_PROGRAM.test(name)).sort();
}

/** One digest over its files, its kernel with the programs beside it, and the version of Node.js. */
export async function digestOfProgram(env: NodeJS.ProcessEnv): Promise<string> {
  const kernel = kernelBinary(env);
  if (kernel === null) throw new ExperimentError("ERR_KERNEL_START", "the kernel is not built");
  const digest = createHash("sha256").update(`node ${process.version}\0`);
  for (const name of await filesOfProgram(env)) await add(digest, name, join(ROOT, name));
  await add(digest, "kernel", kernel);
  for (const name of BESIDE_THE_KERNEL) await add(digest, name, join(dirname(kernel), name));
  return digest.digest("hex");
}

const MOST = 64 * 1024 * 1024;

/** With its length in front no two lists of files have the same bytes. A file that was deleted has none. */
async function add(digest: Hash, name: string, path: string): Promise<void> {
  const own = createHash("sha256");
  if (existsSync(path)) await pipeline(createReadStream(path), own);
  digest.update(`${name.length}:${name}\0${existsSync(path) ? own.digest("hex") : "gone"}\0`);
}
