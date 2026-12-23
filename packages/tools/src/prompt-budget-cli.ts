/**
 * Shows what the beginning of every request costs. With `--check` it fails when a limit is passed (plan §7.2, rule 3 of §4:
 * "enforced in CI").
 *
 *   node packages/tools/src/prompt-budget-cli.ts [--check]
 */
import { fileURLToPath } from "node:url";
import { CORE_TOKENS, measure } from "./prompt/budget.ts";
import { DEFERRED_TOKENS, SKILL_TOKENS } from "./prompt/lists.ts";
import { skillsIn } from "./prompt/skill-files.ts";

const given = process.argv.slice(2);
const wrong = given.filter((word) => word !== "--check");
if (wrong.length > 0) {
  console.error(`prompt-budget: unknown argument ${wrong.join(" ")}`);
  process.exit(2);
}
const skills = skillsIn(fileURLToPath(new URL("../../../defaults/skills", import.meta.url)));
const report = await measure(skills);
const line = (name: string, tokens: number, limit?: number) =>
  console.log(
    `${name.padEnd(34)} ${String(tokens).padStart(5)}${limit === undefined ? "" : ` of ${limit}`}`,
  );
console.log(`tokens, ${report.method}`);
for (const { name, tokens } of report.core) line(`  ${name}`, tokens);
line("system prompt and direct tools", report.coreTokens, CORE_TOKENS);
line("list of tools on the shelf", report.deferredTokens, DEFERRED_TOKENS);
line(`list of skills (${skills.length})`, report.skillTokens, SKILL_TOKENS);
for (const problem of report.over) console.error(`prompt-budget: over the limit: ${problem}`);
if (given.includes("--check") && report.over.length > 0) process.exit(1);
