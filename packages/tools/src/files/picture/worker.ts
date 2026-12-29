/** A thread of its own makes the picture ready, because that takes a second or two and the program goes on meanwhile. */
import { parentPort, workerData } from "node:worker_threads";
import { fitted, PictureFault, type Pixels } from "./pixels.ts";
import { type Prepared, prepared, read } from "./prepare.ts";

/** `side`: a screen wants the points, with the longer side at most so long. Null: a model wants the whole file made anew. */
export interface Wanted {
  readonly bytes: Uint8Array;
  readonly side: number | null;
}
export type Made =
  { readonly done: Prepared } | { readonly points: Pixels } | { readonly why: string };

const answer = (): Made => {
  const wanted = workerData as Wanted;
  const bytes = Buffer.from(wanted.bytes);
  try {
    if (wanted.side !== null) return { points: fitted(read(bytes), wanted.side) };
    return { done: prepared(bytes) };
  } catch (error) {
    // Whatever else goes wrong in a file of a stranger is a damaged file too.
    return { why: error instanceof PictureFault ? error.message : "it is damaged" };
  }
};
parentPort?.postMessage(answer());
