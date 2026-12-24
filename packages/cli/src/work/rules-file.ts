/**
 * The table of rules of a run (plan §8.2): the one of the program, or the one of the owner in `config/router.json`. A second table in
 * `config/router-trial.json` is on trial: it says what it would have done, and nothing more.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultRules, RouterError, type RouterRules, rulesIn } from "@harness/router";

export const RULES_FILE = "config/router.json";
export const TRIAL_FILE = "config/router-trial.json";

export interface FoundRules {
  readonly rules: RouterRules;
  readonly trial: RouterRules | null;
  /** Why the rules on trial are not looked at. The task does not wait for them. */
  readonly problem: string | null;
}

export async function readRules(appHome: string): Promise<FoundRules> {
  const own = await textIn(appHome, RULES_FILE);
  const rules = own === null ? defaultRules() : rulesIn(own, RULES_FILE);
  try {
    const text = await textIn(appHome, TRIAL_FILE);
    return { rules, trial: text === null ? null : rulesIn(text, TRIAL_FILE), problem: null };
  } catch (error) {
    if (!(error instanceof RouterError)) throw error;
    return { rules, trial: null, problem: `the rules on trial are not used: ${error.message}` };
  }
}

async function textIn(appHome: string, name: string): Promise<string | null> {
  try {
    return await readFile(join(appHome, name), "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return null;
    throw new RouterError("ERR_ROUTER_RULES", `${name} cannot be read (${code ?? "no reason"})`);
  }
}
