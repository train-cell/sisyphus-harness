/**
 * What the person has allowed for good, for the page: their rules, their answers about folders, and a yes to all commands like the one of a
 * question (plan §6.2). It is the way of the terminal: the same kinds, the same rule, judged by the same kernel, and the same file.
 */
import type { AlwaysPort, AlwaysRule, SitePermissions } from "@harness/bff";
import type { Io } from "../io.ts";
import { appHomeOf } from "../kernel.ts";
import {
  type Draft,
  draftRule,
  isOurs,
  keepDraft,
  kindOf,
  kindText,
  ownRules,
} from "../work/always.ts";
import { answersIn, standOf } from "../work/folders.ts";

type Approval = Parameters<AlwaysPort["kindOf"]>[0];
type Run = Parameters<AlwaysPort["kindOf"]>[1];

export async function permissionsOf(appHome: string): Promise<SitePermissions> {
  const rules = await ownRules(appHome);
  const folders = await Promise.all((await answersIn(appHome)).map(standOf));
  return {
    rules: rules.map((rule) => {
      const is_always = isOurs(rule.id);
      const day = is_always ? /\b\d{4}-\d{2}-\d{2}\b/.exec(rule.reason) : null;
      return { ...rule, is_always, said_on: day?.[0] ?? null };
    }),
    folders,
  };
}

export function alwaysPort(io: Pick<Io, "env" | "interrupted">): AlwaysPort {
  const appHome = appHomeOf(io.env);
  const draftOf = (approval: Approval, run: Run): Promise<Draft> => {
    const { root: folder } = run.contract.project;
    const place = { appHome, env: io.env, folder, signal: io.interrupted, language: undefined };
    // Without a command there is no kind, and the draft says that.
    return draftRule(place, shellOf(approval, run) ?? "");
  };
  return {
    kindOf(approval, run) {
      const kind = kindOf(shellOf(approval, run) ?? "");
      return kind === null ? null : kindText(kind);
    },
    draft: async (approval, run) => ruleOf(await draftOf(approval, run)),
    async keep(approval, run, sha256) {
      const draft = await draftOf(approval, run);
      if (draft.sha256 !== sha256) return null;
      await keepDraft({ appHome, language: undefined }, draft);
      return ruleOf(draft);
    },
  };
}

function ruleOf({ sha256, asked }: Draft): AlwaysRule {
  const [en, el] = [asked("en"), asked("el")];
  return { sha256, title: { en: en.title, el: el.title }, rows: { en: en.rows, el: el.rows } };
}

/**
 * The command that the kernel would start, or null: it is about something else, about a job that goes on in the background, or the mode of the
 * run asks about every command, whatever a rule says.
 */
function shellOf({ kind, payload }: Approval, { contract }: Run): string | null {
  if (contract.mode !== "accept_edits" && contract.mode !== "worktree") return null;
  const { request, background } = payload as {
    readonly request?: { readonly permission?: unknown; readonly command?: { shell?: unknown } };
    readonly background?: unknown;
  };
  const shell = request?.permission === "process_exec" ? request.command?.shell : undefined;
  return kind === "tool_exec" && background !== true && typeof shell === "string" ? shell : null;
}
