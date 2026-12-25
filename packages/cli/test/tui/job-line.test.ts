/** The end of a background job as one line (plan R31): on the terminal and in the plain output of `run`, in English and in Greek. A phase
 * that the reader does not know says nothing. The streams are real, and nothing here runs a job: `jobs-run` tests the program. */
import { PassThrough, type Writable } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { Language } from "../../src/history/language.ts";
import type { Io } from "../../src/io.ts";
import { Output } from "../../src/output.ts";
import { EventLines } from "../../src/show/events.ts";
import { jobLine } from "../../src/show/job.ts";
import { type Look, lookOf } from "../../src/show/look.ts";
import { type Block, View } from "../../src/tui/view.ts";
import { told } from "./support/events.ts";

const ended = {
  phase: "job",
  job_id: "job-7",
  end: "exited",
  exit_code: 0,
  last_line: "built 12 files",
};

/**
 * The look of the plain output, from the real `lookOf`. stands in: the terminal of the process (its streams and its environment), which
 * the test gives its own: the language is the one that LANG names.
 */
function lookIn(language: Language, stdout: Writable): Look {
  const env = { LANG: language === "el" ? "el_GR.UTF-8" : "en_US.UTF-8" };
  const io = {
    stdin: stdout,
    stdout,
    stderr: stdout,
    env,
    cwd: "/",
    interrupted: new AbortController().signal,
  } as unknown as Io;
  return lookOf(io, true);
}

/** The plain output of one event, as `run` prints it. */
async function plainOf(payload: Record<string, unknown>, language: Language): Promise<string> {
  const out = new PassThrough();
  const err = new PassThrough();
  let text = "";
  out.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  const lines = new EventLines(new Output("human", out, err), lookIn(language, out), false);
  const event = told()("status", payload as never);
  lines.show(event);
  await nextTurn();
  return text;
}

function lastNote(view: View): Block | undefined {
  return view.blocks.findLast((block) => block.kind === "note");
}

describe("the end of a background job, as one line", () => {
  it("says it in English on the terminal and in the plain output, with the last line of its output", async () => {
    expect(jobLine(ended, "en")).toEqual({
      tone: "quiet",
      text: "The background job job-7 ended with exit code 0: built 12 files",
    });

    const view = new View(() => 0, "en");
    view.begins({ runId: "run-1", goal: "g", contextWindow: null });
    view.show(told()("status", ended as never));
    expect(lastNote(view)).toMatchObject({
      kind: "note",
      text: "· The background job job-7 ended with exit code 0: built 12 files",
    });

    expect(await plainOf(ended, "en")).toContain(
      "· The background job job-7 ended with exit code 0: built 12 files",
    );
  });

  it("says it in Greek where the person's language is Greek, on the terminal and in the plain output", async () => {
    const greek = "· Η εργασία στο παρασκήνιο job-7 τελείωσε με κωδικό εξόδου 0: built 12 files";
    const view = new View(() => 0, "el");
    view.begins({ runId: "run-1", goal: "g", contextWindow: null });
    view.show(told()("status", ended as never));
    expect(lastNote(view)).toMatchObject({ kind: "note", text: greek });
    expect(await plainOf(ended, "el")).toContain(greek);
  });

  it("is a warning when the job did not end well, and says the state when there is no exit code", () => {
    expect(jobLine({ ...ended, exit_code: 2 }, "en")).toMatchObject({
      tone: "warn",
      text: "The background job job-7 ended with exit code 2: built 12 files",
    });
    expect(jobLine({ phase: "job", job_id: "job-8", end: "lost" }, "en")).toEqual({
      tone: "warn",
      text: "The background job job-8 was ended together with the kernel",
    });
  });

  it("says nothing for a phase or a state that this reader does not know", async () => {
    const view = new View(() => 0, "en");
    view.begins({ runId: "run-1", goal: "g", contextWindow: null });
    const before = view.blocks.length;
    view.show(
      told()("status", { phase: "job_of_a_later_version", job_id: "job-9", end: "exited" }),
    );
    view.show(told()("status", { phase: "job", job_id: "job-9", end: "something_new" }));
    expect(view.blocks.length).toBe(before);
    expect(jobLine({ phase: "job_of_a_later_version", job_id: "job-9" }, "en")).toBeNull();
    expect(
      await plainOf({ phase: "job_of_a_later_version", job_id: "job-9", end: "exited" }, "en"),
    ).toBe("");
  });
});
