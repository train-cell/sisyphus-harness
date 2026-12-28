/** Pictures that `read` shows to a model, as `picture/prepare.ts` makes them. */
import { extname } from "node:path";
import { Worker } from "node:worker_threads";
import type { ShownPicture } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import type { Prepared } from "./picture/prepare.ts";

export type { Prepared } from "./picture/prepare.ts";
export type PictureMaker = (bytes: Uint8Array, signal: AbortSignal) => Promise<Prepared>;

export const MAX_PICTURE_BYTES = 32 << 20;
const LONGEST_MS = 60_000;
const READ = new Set([".png", ".jpg", ".jpeg"]);
/** Pictures too, and nothing here can read their points. */
const OTHERS = new Set([
  ".gif",
  ".webp",
  ".heic",
  ".heif",
  ".avif",
  ".bmp",
  ".tif",
  ".tiff",
  ".ico",
]);

export const isPicture = (path: string): boolean => {
  const ending = extname(path).toLowerCase();
  return READ.has(ending) || OTHERS.has(ending);
};

/** By its first bytes, for content that has no name. The decoders are loaded only in their thread. */
export const looksLikePicture = (bytes: Buffer): boolean =>
  /^(?:89504e470d0a1a0a|ffd8ff)/u.test(bytes.subarray(0, 8).toString("hex"));

/** As the loop takes it. */
export const shownOf = ({ bytes, mimeType, width, height }: Prepared): ShownPicture => ({
  ...{ content: bytes, mimeType, width, height },
});

const refused = (why: string) =>
  new ToolError(
    "ERR_PICTURE",
    `this picture cannot be shown: ${why}. PNG and JPEG are read here. On a Mac \`sips -s format png FILE --out NEW.png\` makes one of any other.`,
    "none",
  );

/** For a model of which nobody has said what a picture costs. */
export const unseen = () =>
  new ToolError(
    "ERR_PICTURE_UNSEEN",
    "this model gets no pictures. The person can switch them on for a model that sees, with `models add … --picture TOKENS`: the most tokens that one picture costs there. No command shows it to you either: say that you cannot see it.",
    "none",
  );

export const preparePicture: PictureMaker = async (bytes, signal) => {
  signal.throwIfAborted();
  const worker = new Worker(new URL("./picture/worker.ts", import.meta.url), { workerData: bytes });
  let stop: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const said = await new Promise<{ done?: Prepared; why?: string }>((resolve, reject) => {
      stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      timer = setTimeout(() => resolve({ why: "it takes too long" }), LONGEST_MS);
      worker.once("message", resolve);
      worker.once("error", () => resolve({ why: "it needs too much memory, or it is damaged" }));
    });
    if (said.done === undefined) throw refused(said.why ?? "it is damaged");
    // A thread gives plain bytes.
    return { ...said.done, bytes: Buffer.from(said.done.bytes) };
  } finally {
    clearTimeout(timer);
    if (stop !== undefined) signal.removeEventListener("abort", stop);
    await worker.terminate();
  }
};
