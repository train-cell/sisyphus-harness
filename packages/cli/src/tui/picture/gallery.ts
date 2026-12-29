/** The pictures of a conversation, from the record of the kernel or from the project, made ready for this terminal. */
import { createHash } from "node:crypto";
import { KernelEvidence } from "@harness/context";
import { isPrivateFile } from "@harness/importers";
import { picturesOf } from "@harness/runtime";
import { pointsOf } from "@harness/tools/picture";
import type { KernelDoor } from "../../kernel.ts";
import { inFolder } from "../../work/held-file.ts";
import type { FileChange } from "../changes.ts";
import type { Draws } from "../view.ts";
import type { PictureTerminal } from "./ask.ts";
import { type Drawing, drawingOf, MOST_COLUMNS } from "./drawing.ts";

/** So many of one message, or of one list of files. */
const MOST_AT_ONCE = 4;
const MOST_FILE_BYTES = 16 << 20;
/** So many made ones are kept, so that a look at the files every few seconds does not unpack them again. */
const MOST_KEPT = 16;
const READ = /\.(?:png|jpe?g)$/iu;

export class Gallery implements Draws {
  readonly #to: PictureTerminal;
  readonly #kernel: Pick<KernelDoor, "system">;
  readonly #made = new Map<string, Promise<Drawing | null>>();
  readonly #stop: AbortSignal;

  constructor(to: PictureTerminal, kernel: Pick<KernelDoor, "system">, stop: AbortSignal) {
    this.#to = to;
    this.#kernel = kernel;
    this.#stop = stop;
  }

  /** What a message shows: a picture that was read, one that a tool has made, or one that the person has given. */
  async ofMessage(run_id: string, handles: readonly string[]): Promise<readonly Drawing[]> {
    const system = await this.#kernel.system();
    const { contract } = await system.call("run.get", { run_id });
    const { project_id: projectId } = contract.project;
    const text = await new KernelEvidence(system).read(projectId, handles);
    const named = picturesOf(JSON.parse(text) as Parameters<typeof picturesOf>[0]).slice(
      0,
      MOST_AT_ONCE,
    );
    const drawn = await Promise.all(
      named.map(async (picture) => {
        const parts = await Promise.all(
          picture.handles.map(async (handle) => {
            const sha256 = handle.replace(/^evidence:\/\//, "");
            const { data_hex } = await system.call("store.get_blob", {
              sha256,
              project_id: projectId,
            });
            return Buffer.from(data_hex, "hex");
          }),
        );
        return this.#drawn(Buffer.concat(parts));
      }),
    );
    return drawn.filter((one) => one !== null);
  }

  /** The pictures among the files that a run has made or changed. */
  async ofFiles(root: string, files: readonly FileChange[]): Promise<ReadonlyMap<string, Drawing>> {
    const found = new Map<string, Drawing>();
    const asked = files.filter(
      ({ path, how }) => how !== "deleted" && READ.test(path) && !isPrivateFile(path),
    );
    for (const { path } of asked.slice(0, MOST_AT_ONCE)) {
      const now = await inFolder(root, path, MOST_FILE_BYTES);
      const drawing = now.kind === "file" ? await this.#drawn(now.bytes) : null;
      if (drawing !== null) found.set(path, drawing);
    }
    return found;
  }

  /** Null for a file that is none, or a damaged one: then the line stays as it is. */
  #drawn(bytes: Buffer): Promise<Drawing | null> {
    const name = createHash("sha256").update(bytes).digest("hex");
    const known = this.#made.get(name);
    if (known !== undefined) return known;
    const side = MOST_COLUMNS * this.#to.cell.widthPx;
    const drawing = pointsOf(bytes, side, this.#stop).then(
      (points) => drawingOf(points, this.#to),
      () => null, // intentionally ignored: the line of the call says what became of the picture
    );
    this.#made.set(name, drawing);
    const [oldest] = this.#made.keys();
    if (this.#made.size > MOST_KEPT && oldest !== undefined) this.#made.delete(oldest);
    return drawing;
  }
}
