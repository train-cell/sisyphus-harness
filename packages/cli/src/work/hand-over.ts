/**
 * The lessons that wait, handed to the engine (plan §9.2, §10.1). The learning leaves a lesson in the store. Only the engine makes a change
 * of it that a person finds: in `learn`, in `evolve`, in `history --changes` and on the page. So it is asked at once, and not only when
 * somebody says yes: whoever closes the terminal would have lost the two words that lead to the lesson.
 */
import { isDamaged, isLesson, standingOf } from "@harness/bff/wire";
import type { KernelClient } from "@harness/protocol";
import type { Learned } from "@harness/runtime";
import { allChanges } from "../history/changes.ts";
import type { Io } from "../io.ts";
import { askPython, refusalIn } from "../trials/python.ts";

/** What `python -m harness_evolve learned` says about each part with a lesson that waits: why there is no proposal of it. */
export interface HandedOver {
  readonly artifact_id: string;
  readonly code?: string;
  readonly reason?: string;
}

/** Why the engine could not look at all. */
export class NoEngine extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "NoEngine";
    this.code = code;
  }
}

/** The engine looks at every lesson that waits, and proposes those that it may. */
export async function handOver(
  appHome: string,
  io: Pick<Io, "interrupted"> & Partial<Io>,
): Promise<HandedOver[]> {
  const args = ["-m", "harness_evolve", "learned", "--app-home", appHome];
  const { code, out, err } = await askPython({ args, io });
  if (code === 0) return JSON.parse(out) as HandedOver[];
  throw new NoEngine(refusalIn("evolve", err)?.code ?? "ERR_EVOLVE");
}

/** The same for whoever has a lesson already: it lies in the store, and `learn` and `learn yes` ask again and say what is in the way. */
export async function tryHandOver(
  appHome: string,
  io: Pick<Io, "interrupted"> & Partial<Io>,
): Promise<HandedOver[]> {
  // intentionally ignored: without the engine the lesson waits in the store as it is
  return await handOver(appHome, io).catch(() => []);
}

/**
 * What was just learned, or is learned and still waits, goes to the engine. While an older text of it waits, nothing takes its place by itself: the person can be reading it at
 * this moment, and a yes counts for the text on the screen. `learn` and `learn yes` bring the newer one then.
 */
export async function handOverFirst(
  system: Pick<KernelClient, "call">,
  appHome: string,
  { proposal, digest, where }: Learned,
  io: Pick<Io, "interrupted"> & Partial<Io>,
): Promise<void> {
  // One that waits already can have been learned while the engine was not there or learning was off.
  const artifact_id = proposal?.artifact_id ?? (digest === null ? null : where);
  if (artifact_id === null) return;
  try {
    for await (const one of allChanges(system)) {
      if (isDamaged(one) || one.candidate.artifact_id !== artifact_id) continue;
      if (isLesson(one) && standingOf(one) === "awaiting_approval") return;
    }
    await handOver(appHome, io);
  } catch {
    // intentionally ignored: the lesson is learned and lies in the store, and `learn` asks again and says what is in the way
  }
}
