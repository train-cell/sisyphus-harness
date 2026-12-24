/** The flag `runtime.input_check` (plan §11.6 E1): what the files say about the names in the goal, told right before the first request. */
import type { FlagSet, Steering } from "@harness/runtime";
import { type KernelAccess, placeOf, ToolError } from "@harness/tools";
import { type NamesInGoal, NOT_SEARCHED, namesIn } from "./names.ts";

export interface InputCheckOptions {
  readonly flags: FlagSet;
  readonly goal: string;
  readonly root: string;
  readonly kernel: Pick<KernelAccess, "check">;
  readonly signal: AbortSignal;
}

/** Said once. Without the flag nothing is looked at. */
export function inputCheck(options: InputCheckOptions): Steering | undefined {
  const { flags, goal, root, signal } = options;
  if (!flags.isOn("input_check")) return undefined;
  let isSaid = false;
  return async () => {
    if (isSaid) return [];
    isSaid = true;
    const mayHear = (path: string) => mayBeRead(options, path);
    const text = inputCheckText(await namesIn(goal, root, { signal, mayHear }));
    if (text === null) return [];
    flags.fired("input_check");
    return [text];
  };
}

/** A file that the model may not read is not named to it either. */
async function mayBeRead(
  { root, kernel, signal }: InputCheckOptions,
  path: string,
): Promise<boolean> {
  let absolute: string;
  try {
    ({ absolute } = await placeOf(root, path));
  } catch (error) {
    // intentionally ignored: a link out of the project or to nowhere is no file that anybody could mean
    if (error instanceof ToolError) return false;
    throw error;
  }
  const { verdict } = await kernel.check(
    { permission: "fs_read", tool_class: "read", paths: [absolute] },
    signal,
  );
  return verdict === "allow";
}

/** So many names are told. */
const MOST = 5;

/** The news for the model, in one line, or null when every name is clear. */
export function inputCheckText({ missing, several, isPartial }: NamesInGoal): string | null {
  const more = missing.length - MOST;
  const names = missing.slice(0, MOST).map(quoted).join(", ");
  const said = [
    ...(missing.length === 0
      ? []
      : [
          `not in the project: ${names}${more > 0 ? ` and ${more} more` : ""}${isPartial ? NOT_SEARCHED : ""}`,
        ]),
    ...several
      .slice(0, MOST)
      .map(
        ({ name, places, hasMore }) =>
          `${quoted(name)} can mean ${places.map(quoted).join(" or ")}${hasMore ? " or another one" : ""}`,
      ),
  ];
  if (said.length === 0) return null;
  // A file may have any name, also one that would end the frame.
  const line = `Input check of the names in the task: ${said.join("; ")}.`.replace(/</g, "\\u003c");
  return `<notice>\n${line}\n</notice>`;
}

const quoted = (name: string): string => JSON.stringify(name);
