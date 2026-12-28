/**
 * `run --answer FILE`: the last answer of the model goes into a file when the run has ended. A file that is there is not written over
 * without `--force`, and the run checks that before it begins (`run.ts`); here the write itself is exclusive again, so a file that appears
 * meanwhile is not lost either. The file comes to its place as a whole: whoever reads there finds the old one or the new one, and never a part.
 */
import { randomBytes } from "node:crypto";
import {
  chmod,
  constants,
  copyFile,
  link,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { visible } from "@harness/tools";
import { codeOf, messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import type { AnswerFile } from "./begin.ts";

/** The folder takes no other file, or this one is a disk of its own, as in a container. The person has said that it may be written over. */
const IN_PLACE = new Set(["EACCES", "EPERM", "EBUSY", "EXDEV"]);

/** False when the answer is not in the file. The person has read why, and the exit code of the run says it to a program. */
export async function writeAnswer(
  { path, force }: AnswerFile,
  answer: string,
  { output, look }: Pick<Invocation, "output" | "look">,
): Promise<boolean> {
  // The text of a model is shown without the signs that nobody sees; the lines stay as they are.
  const text = visible(answer);
  if (text.trim() === "") {
    output.note(look.warn(`! the run gave no answer, so ${path} is not written`));
    return false;
  }
  try {
    await (force ? replace : putNew)(path, `${text}\n`);
  } catch (error) {
    const why =
      codeOf(error) === "EEXIST"
        ? "a file is there now, and only --force writes over it"
        : messageOf(error);
    output.note(
      look.warn(`! the answer is not in ${path}: ${why}. It stands in the record of the run`),
    );
    return false;
  }
  output.note(look.quiet(`· the answer is in ${path}`));
  return true;
}

/** The text in a file of its own beside the place, for as long as `act` needs to bring it there. */
async function beside(
  place: string,
  text: string,
  act: (part: string) => Promise<void>,
): Promise<void> {
  const part = join(dirname(place), `.answer-${randomBytes(6).toString("hex")}`);
  try {
    await writeFile(part, text, { flag: "wx" });
    await act(part);
  } finally {
    await rm(part, { force: true });
  }
}

/** Fails with `EEXIST` when a file is there. */
const putNew = (path: string, text: string): Promise<void> =>
  beside(path, text, (part) =>
    link(part, path).catch(async (error: unknown) => {
      if (codeOf(error) === "EEXIST") throw error;
      // Not every disk knows a second name for a file.
      await copyFile(part, path, constants.COPYFILE_EXCL);
    }),
  );

/** A link leads to the file that is replaced, and it stays. What is no file, such as a device or a pipe, is written into. */
async function replace(path: string, text: string): Promise<void> {
  // intentionally ignored: nothing is there any more, or a link leads nowhere, and then the file is new
  const place = await realpath(path).catch(() => null);
  if (place === null) return putNew(path, text);
  const found = await stat(place);
  if (!found.isFile()) return writeFile(path, text);
  try {
    await beside(place, text, async (part) => {
      await chmod(part, found.mode & 0o777);
      await rename(part, place);
    });
  } catch (error) {
    if (!IN_PLACE.has(codeOf(error))) throw error;
    await writeFile(place, text);
  }
}
