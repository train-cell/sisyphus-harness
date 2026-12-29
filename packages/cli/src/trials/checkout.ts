/**
 * What only a checkout of the harness has. An installed program tries changes of itself, but the experiments about the harness itself are
 * work on it, and they are not in the archive (packaging/manifest.toml).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { NotAvailable } from "../errors.ts";
import { ROOT } from "./python.ts";

/** An installed program has no `.git` beside its code. A checkout has one, a worktree too (`checkout_missing` in python/harness_evolve). */
export const hasCheckout = (root: string = ROOT): boolean => existsSync(join(root, ".git"));

export function needsExperiments(): void {
  if (existsSync(join(ROOT, "evals/experiments/README.md"))) return;
  throw new NotAvailable(
    `the experiments are not in an installed program. They run in a git checkout of ${BRAND.name}: docs/guides/CLI.md there says how`,
  );
}
