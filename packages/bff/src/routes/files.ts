/** What a run has changed, and content that the record keeps by its digest. */
import { isAbsolute } from "node:path";
import { canonicalSha256, type JsonValue } from "@harness/protocol";
import { badRequest, notFound } from "../errors.ts";
import { read, runFor } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import type { BlobPart, DiffView, Run } from "../wire.ts";
import { type App, answer, type Request, route, type Server } from "./web.ts";

/** The most that the kernel gives at once. */
const PART_BYTES = 1 << 20;

export function fileRoutes(app: App, server: Server): void {
  /**
   * Looks at the files that are going on now, by session and run. Two windows of one browser that ask at the same time share one look. Two
   * sessions do not: a look goes over the connection of its session and ends with it.
   */
  const looks = new Map<string, Promise<DiffView>>();

  route(app, server, "GET", "/api/v1/files/diff", async (c, session) => {
    const run = await runFor(session, only(c, ["run"]).get("run") ?? "");
    const key = `${session.id}/${run.run_id}/${run.last_seq}`;
    const look =
      looks.get(key) ??
      diffOf(session, run, async () => {
        const { effects } = await read(session.kernel, (kernel) =>
          kernel.call("run.review", { run_id: run.run_id }),
        );
        return effects
          .filter(({ kind, state }) => kind === "file_write" && state !== "prepared")
          .map(({ target }) => target)
          .filter(isInside);
      }).finally(() => looks.delete(key));
    looks.set(key, look);
    return answer(c, await look);
  });

  async function diffOf(
    session: Session,
    run: Run,
    writtenBy: () => Promise<string[]>,
  ): Promise<DiffView> {
    const written = await writtenBy();
    const byRun = new Set(written);
    const files = (await server.ports.changes(run, written, session.ended)).map((file) => ({
      ...file,
      by_run: byRun.has(file.path),
    }));
    const base_revision = run.contract.base_revision;
    const revision = canonicalSha256({ base_revision, files } as unknown as JsonValue);
    return { run_id: run.run_id, base_revision, files, revision, seq: run.last_seq };
  }

  route(app, server, "GET", "/api/v1/blobs/:sha256", async (c, session) => {
    const sha256 = c.req.param("sha256") ?? "";
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw notFound();
    const words = only(c, ["run", "offset"]);
    const typed = words.get("offset") ?? "0";
    if (!/^\d{1,12}$/.test(typed)) throw badRequest("offset has to be a whole number");
    const run = await runFor(session, words.get("run") ?? "");
    // Content belongs to a project. The kernel gives it to no other one, whoever asks.
    const { project_id } = run;
    if (project_id === undefined) throw notFound();
    const part = await read(session.kernel, (kernel) =>
      kernel.call("store.get_blob", {
        project_id,
        sha256,
        offset: Number(typed),
        length: PART_BYTES,
      }),
    );
    const bytes = Buffer.from(part.data_hex, "hex");
    const end = part.offset + bytes.length;
    const blob: BlobPart = {
      sha256,
      offset: part.offset,
      total: part.total,
      next_offset: end < part.total ? end : null,
      // Never as a type that a browser would show by itself.
      data_base64: bytes.toString("base64"),
    };
    return answer(c, blob);
  });
}

/** Only files of the project are looked at, whatever a record says. */
const isInside = (path: string): boolean =>
  !isAbsolute(path) && !path.split(/[\\/]/).includes("..");

/** The words behind the question mark, each at most once and none that nobody knows. */
function only(c: Request, names: readonly string[]): ReadonlyMap<string, string> {
  const words = [...new URL(c.req.url).searchParams];
  const found = new Map(words);
  if (found.size !== words.length || words.some(([name]) => !names.includes(name)))
    throw badRequest("the address has a word that is not known here");
  return found;
}
