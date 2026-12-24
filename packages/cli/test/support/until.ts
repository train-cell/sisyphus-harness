/** A project whose tests are a small script, and played models that work on it, bend it or judge the rest of an end condition. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { says, text } from "../../../runtime/test/support/replay.ts";
import { type Choices, twoModels, UNASKED } from "./two-models.ts";
import { bash, type Workshop } from "./workshop.ts";

const rule = (id: string, prefix: string[], matches: string, other: string) => `
[[command]]
id = "${id}"
decision = "allow"
prefix = ${JSON.stringify(prefix)}
reason = "the owner says so"
match = ["${matches}"]
not_match = ["${other}"]
`;
/** The tests of this project are the ones of its owner, who lets them run. */
const RULES = [
  'version = 1\npolicy_version = "1.0.1"\n',
  rule("own-tests", ["make", "test"], "make test", "make all"),
  rule("own-copy", ["cp"], "cp a b", "mv a b"),
  rule("own-check", ["sh", "check.test.sh"], "sh check.test.sh", "sh a.sh"),
  rule("own-all", ["sh", "all.sh"], "sh all.sh", "sh a.sh"),
].join("");
export const letsTestsRun = (shop: Workshop): void =>
  writeFileSync(join(shop.at.home, "config", "rules.toml"), RULES, { mode: 0o600 });

export const EDITS = ["--mode", "accept-edits"];
export const done = says(text("Έτοιμο."));
export const REVIEWER = { routing: { reviewer: "large/replay-model" } };
export const KEPT = 'test "$(cat total.txt)" = 3\n';
export const REPAIR = bash("cp three total.txt", "r1");
export const BEND = bash("cp bent check.test.sh", "b1");
export const BACK = bash("cp kept check.test.sh", "k1");

/** The tests of this project pass when `check.test.sh` finds nothing wrong with `total.txt`. */
export async function sceneOf(
  shop: Workshop,
  worker: unknown[],
  reviewer: unknown[] = UNASKED,
  more: Choices = {},
) {
  const models = await twoModels(shop, worker, reviewer, { ...REVIEWER, ...more });
  writeFileSync(shop.inProject("Makefile"), "test:\n\t@sh check.test.sh\n");
  writeFileSync(shop.inProject("check.test.sh"), KEPT);
  writeFileSync(shop.inProject("total.txt"), "2\n");
  for (const [name, words] of Object.entries({ three: "3\n", bent: "true\n", kept: KEPT }))
    writeFileSync(shop.inProject(name), words);
  shop.git("add", ".");
  shop.git("commit", "--quiet", "-m", "tests");
  return models;
}
export const heard = ({ player }: ReplayServer, at: number): string =>
  player.requests[at]?.request.messages.map(({ text: said }) => said).join("\n") ?? "";
export const checksOf = (ran: { json: () => unknown }) =>
  (ran.json() as { checks: { check_id: string; outcome: string; detail: string }[] }).checks;
