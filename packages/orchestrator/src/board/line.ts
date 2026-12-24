/**
 * One line of the board as the record can hold it. The kernel takes no event of more than 64 KiB and counts bytes: a Greek letter has two, and
 * a line break has two in the record. A line that is refused would end the whole task, so the texts are shortened before.
 */
import { endWithin, sizeOf } from "../text.ts";
import type { Change } from "./state.ts";

/** Bytes in the record. Together they leave room for everything else in the line. */
const WHY = 8_000;
const ANSWER = 28_000;
const FILES = 16_000;
/** The plan of a planner, or what a step of a script has given. */
const RESULT = 56_000;

/** Of many files the first names. Whoever has to know all of them asks git for the commit. */
function namesWithin(files: readonly string[], most: number): readonly string[] {
  let size = 0;
  const end = files.findIndex((name) => {
    size += sizeOf(name) + 1;
    return size > most;
  });
  return end === -1 ? files : files.slice(0, end);
}

export function fitting(change: Change): Change {
  switch (change.change) {
    case "hand_in": {
      const { answer, why, files } = change;
      return {
        ...change,
        answer: endWithin(answer, ANSWER),
        why: why === null ? null : endWithin(why, WHY),
        files: namesWithin(files, FILES),
      };
    }
    case "return":
    case "give_up":
    case "uncertain":
    case "alone":
      return { ...change, why: endWithin(change.why, WHY) };
    case "note":
      return { ...change, text: endWithin(change.text, WHY) };
    case "step_end": {
      const { result } = change;
      return { ...change, result: { ...result, text: endWithin(result.text, RESULT) } };
    }
    default:
      return change;
  }
}
