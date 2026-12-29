/**
 * The file of permission rules that the person has written, when it is wrong (plan §6.2). The kernel refuses every call then, and it says so of each
 * call by itself, to the model. So the person hears it here, before anything is sent, with the place and the way out.
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { BRAND, type KernelClient, KernelError } from "@harness/protocol";
import { Refused } from "../errors.ts";
import type { Language } from "../history/language.ts";

export const RULES_FILE = "config/rules.toml";
/** The kernel has read the file and does not take it. Nothing else has a code that begins so. */
export const isRulesError = (error: unknown): error is KernelError =>
  error instanceof KernelError && error.code.startsWith("ERR_RULES_");

const rules = `${BRAND.command} rules`;
const WORDS = {
  en: {
    folder: "a folder stands in the place of the file",
    noFile: "what stands in its place is no file",
    wrong: (file: string, why: string) =>
      `your own file of rules is wrong, and as long as it is, the kernel refuses every call. So no model was asked. The file: ${file}. What is wrong: ${why}. Repair it until \`${rules}\` says that it is right, or move it away, and then the rules of the program count alone`,
  },
  el: {
    folder: "στη θέση του αρχείου είναι ένας φάκελος",
    noFile: "αυτό που είναι στη θέση του δεν είναι αρχείο",
    wrong: (file: string, why: string) =>
      `το δικό σου αρχείο κανόνων έχει λάθος, και όσο το έχει, ο πυρήνας αρνείται κάθε κλήση. Γι' αυτό δεν ρωτήθηκε κανένα μοντέλο. Το αρχείο: ${file}. Το λάθος: ${why}. Διόρθωσέ το μέχρι το \`${rules}\` να πει ότι είναι σωστό, ή βάλ' το αλλού, και τότε ισχύουν μόνο οι κανόνες του προγράμματος`,
  },
} as const;

/** Why this place has no file that anybody could read, or null. The kernel says of a folder only that it does not take it. */
export async function noFileAt(file: string, language: Language = "en"): Promise<string | null> {
  const found = await lstat(file).catch(() => null); // intentionally ignored: whoever reads it next says why
  if (found === null || found.isFile() || found.isSymbolicLink()) return null;
  return found.isDirectory() ? WORDS[language].folder : WORDS[language].noFile;
}

/** Throws in plain words when the kernel does not take the rules of the person. One question about a command that nobody runs. It writes nothing. */
export async function rulesMustCount(
  system: Pick<KernelClient, "call">,
  {
    appHome,
    run_id,
    language = "en",
  }: { appHome: string; run_id: string; language?: Language | undefined },
): Promise<void> {
  try {
    await system.call("trust.check_permission", {
      run_id,
      request: { permission: "process_exec", tool_class: "shell", command: { shell: "true" } },
    });
  } catch (error) {
    // Every other refusal is about this one command, and the call that needs an answer gets its own.
    if (!isRulesError(error)) return;
    const file = join(appHome, RULES_FILE);
    const why = (await noFileAt(file, language)) ?? error.message;
    throw new Refused(error.code, WORDS[language].wrong(file, why));
  }
}
