/**
 * A full disk and a ledger that cannot be written, as the person and a program see them (edge case row 10: `claude -p` exited 0 in
 * silence when a full disk lost transcript lines). The error is the one the kernel reports. The exit code and the words are read by the
 * real functions of the command line, `exitOfError` and `Output.failure`. A full disk is not made here: the kernel's own tests hold that
 * nothing new begins on a low disk, and that a repeat still gets its stored answer.
 */
import { Writable } from "node:stream";
import { KernelError } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { exitOfError } from "../src/exit.ts";
import { type Form, Output } from "../src/output.ts";

function capture(form: Form) {
  let out = "";
  let err = "";
  const stdout = new Writable({
    write(chunk, _encoding, done) {
      out += chunk;
      done();
    },
  });
  const stderr = new Writable({
    write(chunk, _encoding, done) {
      err += chunk;
      done();
    },
  });
  const output = new Output(form, stdout, stderr);
  return { output, words: () => ({ out, err }) };
}

const fullDisk = new KernelError({
  code: "ERR_LOW_DISK",
  message: "the free disk space is low",
  outcome: "answered",
});

/** What the kernel says when the system refuses a write of the ledger. `kernel-start.test.ts` has it from the real kernel. */
const unwritable = new KernelError({
  code: "ERR_FILE_CLOSED",
  message:
    "the ledger cannot be written: state/ledger.sqlite or its folder is closed for this program, or the disk only reads",
  outcome: "answered",
});

describe("a full disk on the command line", () => {
  it("ends with exit 6, and says the words of the kernel with its code", async () => {
    const { output, words } = capture("human");
    const exit = exitOfError(fullDisk);
    output.failure(fullDisk, exit);
    await output.flush();
    expect(exit).toBe(6);
    expect(words()).toEqual({ out: "", err: "the free disk space is low (ERR_LOW_DISK)\n" });
  });

  it("gives a program one line with the code and the exit number, and nothing on the standard output in the human form", async () => {
    const { output, words } = capture("json");
    output.failure(fullDisk, exitOfError(fullDisk));
    await output.flush();
    expect(JSON.parse(words().out)).toEqual({
      error: { code: "ERR_LOW_DISK", message: "the free disk space is low", exit_code: 6 },
    });
  });
});

describe("a ledger that cannot be written on the command line", () => {
  it("ends with exit 6 and names its code; its words are the kernel's, as they are", async () => {
    const { output, words } = capture("human");
    const exit = exitOfError(unwritable);
    output.failure(unwritable, exit);
    await output.flush();
    expect(exit).toBe(6);
    expect(words().err).toBe(`${unwritable.message} (ERR_FILE_CLOSED)\n`);
  });
});
