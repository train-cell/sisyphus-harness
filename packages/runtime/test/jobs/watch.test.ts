/** A job of the model that is watched for words (M1.5 §7.6): the new lines of the job that have a word reach the run between its calls, once,
 * at most 20 lines at once and 5 times a minute, the rest counted. The kernel is a stand-in at its two answers, the job's output and the
 * outbox of the session: the test sees each call and what the watch keeps, and the clock is set by the test. */
import { type KernelClient, KernelError, type Retry } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { SessionMessages } from "../../src/interaction/messages.ts";

/** stands in: the kernel's job output and outbox for one session; `call` answers only what the watch asks. */
class Kernel {
  readonly calls: [string, Record<string, unknown>][] = [];
  readonly rows: { outbox_id: string; key: string; payload: unknown }[] = [];
  #output = "";
  #state: "running" | "ended" = "running";
  /** What the kernel answers instead of the output of a job. */
  readonly refuses = new Map<string, Error>();

  print(text: string): void {
    this.#output += text;
  }
  end(): void {
    this.#state = "ended";
  }
  get reads(): number {
    return this.calls.filter(([method]) => method === "jobs.read").length;
  }

  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    this.calls.push([method, params]);
    if (method === "jobs.read") {
      const refusal = this.refuses.get(String(params.job_id));
      if (refusal !== undefined) throw refusal;
      const offset = Number(params.offset);
      const limit = Number(params.limit);
      const bytes = Buffer.from(this.#output, "utf8");
      return {
        job: { job_id: params.job_id, state: this.#state },
        offset,
        total: bytes.length,
        data_hex: bytes.subarray(offset, offset + limit).toString("hex"),
      };
    }
    if (method === "ledger.outbox_enqueue") {
      const row = {
        outbox_id: `o${this.rows.length + 1}`,
        key: String(params.key),
        payload: params.payload,
      };
      this.rows.push(row);
      return { outbox: row, existed: false };
    }
    if (method === "ledger.outbox_pending") return this.rows;
    throw new Error(`no answer for ${method}`);
  }
}

const refusal = (code: string, retry: Retry, message = "no") =>
  new KernelError({ code, message, retry, outcome: "answered" });

const asKernel = (kernel: Kernel) => kernel as unknown as Pick<KernelClient, "call">;

/** The lines that a watch has kept, as the run is told them, in order. */
const told = (kernel: Kernel): string[] =>
  kernel.rows.map((row) => String((row.payload as { text: string }).text));

function watching(redact?: (text: string) => string) {
  const kernel = new Kernel();
  let now = 0;
  const messages = new SessionMessages(asKernel(kernel), "s1", redact);
  const watches = messages.watchesOf("r1", { now: () => now });
  return {
    kernel,
    watches,
    messages,
    at: (ms: number) => {
      now = ms;
    },
  };
}

describe("an output that cannot be read as it should be", () => {
  it("ends its watch and not the run: the model hears it once, and the other jobs are watched as before", async () => {
    const { kernel, watches } = watching((text) => text.replaceAll("SECRET", "***"));
    await watches.watch("job-1", ["ERROR"]);
    await watches.watch("job-2", ["ERROR"]);
    kernel.refuses.set("job-1", refusal("ERR_IO", "never", "the file SECRET is gone"));
    kernel.print("ERROR one\n");
    await watches.collect();
    await watches.collect();
    expect(told(kernel)).toEqual([
      expect.stringMatching(/^\[job job-1 is not watched any more.*the file \*\*\* is gone/),
      expect.stringContaining("job job-2 printed"),
    ]);
  });

  it("is read again at the next look when the kernel only asks for patience", async () => {
    const { kernel, watches } = watching();
    await watches.watch("job-1", ["ERROR"]);
    kernel.refuses.set("job-1", refusal("ERR_BUSY", "safe"));
    kernel.print("ERROR one\n");
    await watches.collect();
    expect(kernel.rows).toEqual([]);
    kernel.refuses.clear();
    await watches.collect();
    expect(told(kernel)).toEqual([expect.stringContaining("ERROR one")]);
  });

  it("ends the run as everywhere when the kernel itself is gone", async () => {
    const { kernel, watches } = watching();
    await watches.watch("job-1", ["ERROR"]);
    const gone = new KernelError({ code: "ERR_CLOSED", message: "gone", outcome: "not_sent" });
    kernel.refuses.set("job-1", gone);
    await expect(watches.collect()).rejects.toBe(gone);
  });
});

describe("more output than one read has", () => {
  const LONG = 65_536;

  it("is read to its end in one look, and no line is cut in two, also not at the end of the job", async () => {
    for (const ends of [false, true]) {
      const { kernel, watches } = watching();
      await watches.watch("job-1", ["ERROR"]);
      // The line lies on the border of two reads.
      kernel.print(
        `${"x".repeat(LONG - 10)}\nERROR on the border\n${"y".repeat(LONG)}\nERROR last\n`,
      );
      if (ends) kernel.end();
      await watches.collect();
      const all = told(kernel).join("\n");
      expect(all).toContain("\nERROR on the border");
      expect(all).toContain("\nERROR last");
    }
  });

  it("is still one message with at most 20 lines, and the count of all others", async () => {
    const { kernel, watches } = watching();
    await watches.watch("job-1", ["ERROR"]);
    for (let n = 1; n <= 30; n += 1) kernel.print(`ERROR ${n} ${"z".repeat(LONG / 8)}\n`);
    await watches.collect();
    expect(kernel.rows).toHaveLength(1);
    const [text = ""] = told(kernel);
    expect(text.split("\n").filter((line) => line.startsWith("ERROR"))).toHaveLength(20);
    expect(text).toContain("10 more lines with these words were not given");
  });

  it("cuts a line without an end between two letters and never in one", async () => {
    for (const shift of [0, 1, 2, 3]) {
      const { kernel, watches } = watching();
      await watches.watch("job-1", ["ERROR"]);
      kernel.print(`${"x".repeat(shift)}${"🙂".repeat(LONG / 4)}ERROR`);
      kernel.end();
      await watches.collect();
      const all = told(kernel).join("\n");
      expect(all).toContain("ERROR");
      expect(all).not.toContain("\ufffd");
    }
  });
});

describe("a job is watched for words, and its new lines reach the run between its calls", () => {
  it("the new lines with a word are kept once, with the lines before the watch left out and a word matched without regard to case", async () => {
    const { kernel, watches, messages } = watching();
    kernel.print("before the watch\n");
    expect(await watches.watch("job-1", ["ERROR"])).toMatchObject({ ok: true });
    kernel.print("fine\nERROR one\nerror low\nERROR two\n");
    await watches.collect();
    expect(kernel.rows).toHaveLength(1);
    const [text] = told(kernel);
    expect(text).toContain("ERROR one\nerror low\nERROR two");
    expect(text).not.toContain("fine");
    expect(text).not.toContain("before the watch");
    // Nothing new since: nothing more is kept.
    await watches.collect();
    expect(kernel.rows).toHaveLength(1);
    // The run reads it as words that come without a person: they are not held back.
    const [waiting] = await messages.inboxOf("r1", watches)();
    expect(waiting?.holds).toBe(false);
  });

  it("the inbox of the run reads the new lines itself, so a line printed before the model's next call is among what it takes", async () => {
    const { kernel, watches, messages } = watching();
    await watches.watch("job-1", ["ERROR"]);
    kernel.print("ERROR at the inbox\n");
    const inbox = messages.inboxOf("r1", watches);
    const [first] = await inbox();
    expect(first?.text).toContain("ERROR at the inbox");
    expect(first?.holds).toBe(false);
    // The same inbox again, with nothing new: no second row for the same line.
    await inbox();
    expect(kernel.rows).toHaveLength(1);
  });

  it("at most 20 lines come at once, and the rest are counted in the same message", async () => {
    const { kernel, watches } = watching();
    await watches.watch("job-1", ["ERROR"]);
    for (let n = 1; n <= 25; n++) kernel.print(`ERROR ${n}\n`);
    await watches.collect();
    const [text] = told(kernel);
    expect(text?.split("\n").filter((line) => line.startsWith("ERROR"))).toHaveLength(20);
    expect(text).toContain("5 more lines with these words were not given");
  });

  it("five deliveries a minute: a sixth in the same minute is counted, and the next one says how many it did not give", async () => {
    const { kernel, watches, at } = watching();
    at(0);
    await watches.watch("job-1", ["ERROR"]);
    for (let n = 1; n <= 6; n++) {
      kernel.print(`ERROR ${n}\n`);
      await watches.collect();
    }
    expect(kernel.rows).toHaveLength(5);
    expect(told(kernel).join("\n")).not.toContain("ERROR 6");
    at(61_000);
    kernel.print("ERROR 7\n");
    await watches.collect();
    expect(kernel.rows).toHaveLength(6);
    expect(told(kernel)[5]).toContain("ERROR 7");
    expect(told(kernel)[5]).toContain("1 more lines with these words were not given");
  });

  it("a line that is not finished yet is kept when it is finished, and the last line of a job that has ended is kept without its newline", async () => {
    const { kernel, watches } = watching();
    await watches.watch("job-1", ["ERROR"]);
    kernel.print("ERROR par");
    await watches.collect();
    expect(kernel.rows).toHaveLength(0);
    kernel.print("tial\n");
    await watches.collect();
    expect(told(kernel)).toEqual([expect.stringContaining("ERROR partial")]);
    kernel.print("ERROR last");
    kernel.end();
    await watches.collect();
    expect(told(kernel)[1]).toContain("ERROR last");
    // The watch has ended with the job: no more reads of it.
    const reads = kernel.reads;
    await watches.collect();
    expect(kernel.reads).toBe(reads);
  });

  it("a job that has ended cannot be watched, and nothing is kept for it", async () => {
    const { kernel, watches } = watching();
    kernel.end();
    expect(await watches.watch("job-1", ["ERROR"])).toMatchObject({ ok: false });
    expect(kernel.rows).toHaveLength(0);
  });

  it("what the watch keeps is redacted before it is written down", async () => {
    const { kernel, watches } = watching((text) => text.replaceAll("SECRET", "***"));
    await watches.watch("job-1", ["ERROR"]);
    kernel.print("ERROR SECRET here\n");
    await watches.collect();
    const [text] = told(kernel);
    expect(text).toContain("ERROR *** here");
    expect(text).not.toContain("SECRET");
  });
});
