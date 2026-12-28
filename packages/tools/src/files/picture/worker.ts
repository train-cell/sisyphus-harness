/** A thread of its own makes the picture ready, because that takes a second or two and the program goes on meanwhile. */
import { parentPort, workerData } from "node:worker_threads";
import { PictureFault } from "./pixels.ts";
import { prepared } from "./prepare.ts";

const answer = () => {
  try {
    return { done: prepared(Buffer.from(workerData as Uint8Array)) };
  } catch (error) {
    // Whatever else goes wrong in a file of a stranger is a damaged file too.
    return { why: error instanceof PictureFault ? error.message : "it is damaged" };
  }
};
parentPort?.postMessage(answer());
