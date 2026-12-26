/**
 * The persona file (`SOUL.md` in the home) for the page: its text, the count that a run would make of it, and a change of it. The version
 * before the last change is kept beside it, and a save that is cut off in the middle loses neither of the two.
 */
import { createHash } from "node:crypto";
import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Site, SiteSoul, SiteSoulChange, SiteSoulCount } from "@harness/bff";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { readModels } from "../models/settings.ts";
import { writePrivate } from "../private-file.ts";
import { NotCounted, PERSONA_FILE, sizeOfPersona } from "../work/persona.ts";

/** The version before the last change. */
const PREVIOUS = "SOUL.previous.md";
/**
 * The text that a save is about to replace. It becomes the version before only when the new text is in its place, so it stands here only in
 * the middle of a save, or after a save that was cut off.
 */
const REPLACED = "SOUL.replaced.md";

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The text of a file of the person, or null when there is no such file. */
async function textOf(place: string): Promise<string | null> {
  try {
    return await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export interface SoulAround {
  readonly appHome: string;
  readonly withKernel: <T>(job: (kernel: KernelDoor) => Promise<T>) => Promise<T>;
  readonly oneAtATime: <T>(job: () => Promise<T>) => Promise<T>;
}

export function soulSiteOf({
  appHome,
  withKernel,
  oneAtATime,
}: SoulAround): Required<Pick<Site, "soul" | "soulCount" | "writeSoul">> {
  const place = join(appHome, PERSONA_FILE);
  const previous = join(appHome, PREVIOUS);
  const replaced = join(appHome, REPLACED);
  /**
   * What a save that was cut off has left. When it is the text that is still in force, the save did not happen. Any other text was replaced,
   * so it is the version before.
   */
  const leftBy = async (now: string | null): Promise<"nothing" | "undone" | "done"> => {
    const left = await textOf(replaced);
    if (left === null) return "nothing";
    return left === now ? "undone" : "done";
  };

  return {
    soul: async (): Promise<SiteSoul> => {
      const text = await textOf(place);
      const before = (await leftBy(text)) === "done" ? replaced : previous;
      return {
        text: text ?? "",
        revision: text === null ? null : digestOf(text),
        previous: await textOf(before),
      };
    },
    soulCount: (text) =>
      withKernel(async (kernel): Promise<SiteSoulCount> => {
        const { providers } = await readModels(appHome);
        const models = providers.flatMap((provider) => provider.models.map(({ id }) => id));
        try {
          const { tokens, byTokenizer } = await sizeOfPersona(text, await kernel.system(), models);
          return { kind: byTokenizer ? "counted" : "estimated", tokens };
        } catch (error) {
          if (error instanceof NotCounted) return { kind: "unavailable", reason: error.message };
          throw error;
        }
      }),
    writeSoul: (expected, text) =>
      oneAtATime(() =>
        withKernel((kernel) =>
          inTurn(kernel, PERSONA_FILE, async (): Promise<SiteSoulChange> => {
            const current = await textOf(place);
            const revision = current === null ? null : digestOf(current);
            if (revision !== expected) return { kind: "stale", revision };
            // The same text again is no change, so the version before stays the one it was.
            if (current === text) return { kind: "written", revision: digestOf(text) };
            const left = await leftBy(current);
            if (left === "done") await rename(replaced, previous);
            if (left === "undone") await rm(replaced, { force: true });
            // Three steps, and after each of them both texts are there: see `leftBy` for a save that is cut off after one of them.
            if (current !== null) await writePrivate(replaced, current);
            await writePrivate(place, text);
            if (current !== null) await rename(replaced, previous);
            return { kind: "written", revision: digestOf(text) };
          }),
        ),
      ),
  };
}
