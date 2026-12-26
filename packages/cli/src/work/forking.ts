/**
 * What a fork does not have, as codes with their values (plan H13 "fork"). A code says what is missing and what the numbers were; the words
 * are made from the code, here in English for the terminal. A gap is never a 0 standing in for something that was not kept: when nothing
 * was kept, the code says so.
 */
import type { Gap } from "@harness/bff";
import { count } from "../show/look.ts";
import { everySign } from "../show/signs.ts";
import type { FoundProject } from "./project.ts";
import type { TurnContext } from "./turns.ts";

/** What of the files of a turn is not the same now: a commit that moved, or changes that were there then and are not now. */
export function filesGap(
  then: TurnContext | null,
  now: FoundProject,
  turn: number,
  last: number,
  copied: boolean,
): Gap[] {
  if (then === null) return [{ code: "context_not_kept" }];
  if (then.commit !== now.base)
    return [{ code: "base_moved", was: then.commit, now: now.base, copied }];
  if (!copied && turn < last && (then.changed_files > 0 || now.changed.length > 0))
    return [{ code: "files_moved", was: then.changed_files, now: now.changed.length }];
  return [];
}

/** Changes of a person, or of another conversation, that no commit has. */
export function othersGap(paths: readonly string[]): Gap[] {
  if (paths.length === 0) return [];
  return [{ code: "others_changed", paths: [...paths] }];
}

export const short = (commit: string | null): string => commit?.slice(0, 12) ?? "no commit";

/** The sentence of a gap, for the terminal. */
export function gapText(gap: Gap): string {
  switch (gap.code) {
    case "folder_gone":
      return `the folder of the project is not there any more: ${gap.root}`;
    case "context_not_kept":
      return "nothing was kept of the state of the files at that turn";
    case "base_moved":
      return gap.copied
        ? `the project was at ${short(gap.was)} then and is at ${short(gap.now)} now. The copy has what this conversation changed, and the other files are the ones of now`
        : `the project was at ${short(gap.was)} then and is at ${short(gap.now)} now. The files are the ones of now`;
    case "files_moved":
      return `${count(gap.was, "file")} had changes then, ${gap.now} now. The files are the ones of now`;
    case "others_changed": {
      const some = gap.paths.slice(0, 5).map(everySign).join(", ");
      const more = gap.paths.length > 5 ? ` and ${gap.paths.length - 5} more` : "";
      const files = count(gap.paths.length, "file that is", "files that are");
      return `the copy does not have ${files} in no commit and not from this conversation: ${some}${more}`;
    }
    case "files_not_kept":
      return "the runs of this conversation kept no copies of files, so what they changed is not brought back";
    case "parts_not_kept":
      return "the versions of the parts of the harness that the run worked with were not kept";
    case "model_differs":
      return `the run worked with ${gap.was}. A new run takes your default, ${gap.now}, unless you name one`;
  }
}
