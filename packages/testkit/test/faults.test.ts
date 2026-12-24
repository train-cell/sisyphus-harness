import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEgressGuard } from "../src/egress/guard.ts";
import { defineFaultPoint, faultPoint, listFaultPoints } from "../src/faults/fault-point.ts";
import {
  type FaultRunOptions,
  type FaultRunResult,
  runProgram,
  runUntilFault,
} from "../src/faults/run.ts";

const faultModule = fileURLToPath(new URL("../src/faults/fault-point.ts", import.meta.url));
let folder = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "faults-test-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A child program that passes three named steps, with the fault point at each of them. */
function writeProgram(name: string): string {
  const path = join(folder, `${name}.mjs`);
  writeFileSync(
    path,
    [
      `import { defineFaultPoint, faultPoint } from ${JSON.stringify(faultModule)};`,
      `defineFaultPoint("step.read", "reads the input");`,
      `defineFaultPoint("step.write", "writes the output");`,
      `for (let i = 1; i <= 3; i += 1) {`,
      `  faultPoint("step.read");`,
      `  faultPoint("step.write");`,
      `}`,
      `console.log("finished");`,
    ].join("\n"),
  );
  return path;
}

describe("fault points", () => {
  it("lists the names that were defined, sorted", () => {
    defineFaultPoint("zz.last", "a test point");
    defineFaultPoint("aa.first", "a test point");
    const names = listFaultPoints().filter((name) => /^(aa|zz)\./.test(name));
    expect(names).toEqual(["aa.first", "zz.last"]);
  });

  it("does nothing when no fault is set", () => {
    defineFaultPoint("quiet.step", "does nothing");
    const previous = process.env.HARNESS_FAULT;
    delete process.env.HARNESS_FAULT;
    try {
      expect(() => faultPoint("quiet.step")).not.toThrow();
    } finally {
      if (previous !== undefined) process.env.HARNESS_FAULT = previous;
    }
  });

  it("refuses a point that was never defined, so a typo cannot hide", () => {
    expect(() => faultPoint("no.such.point")).toThrow(/ERR_FAULT_UNKNOWN/);
  });

  it("refuses a bad name in the variable, even when the name is not the one that fires", async () => {
    const program = writeProgram("bad-spec");
    const run = await runProgram({
      command: process.execPath,
      args: [program],
      env: { HARNESS_FAULT: "step.read:zero" },
    });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toMatch(/ERR_FAULT_SPEC/);
  });

  it("kills the process with SIGKILL at the first time of the named step, and proves it", async () => {
    const program = writeProgram("first");
    const result = await runUntilFault({
      command: process.execPath,
      args: [program],
      env: {},
      fault: "step.write",
      folder,
    });
    expect(result).toEqual({ at: "step.write", count: 1, signal: "SIGKILL" });
  });

  it("kills at the third time when the variable names the count", async () => {
    const program = writeProgram("third");
    const result = await runUntilFault({
      command: process.execPath,
      args: [program],
      env: {},
      fault: "step.read:3",
      folder,
    });
    expect(result).toEqual({ at: "step.read", count: 3, signal: "SIGKILL" });
  });

  it("allows a restart: the same program runs to the end once the fault is off", async () => {
    const program = writeProgram("restart");
    await runUntilFault({
      command: process.execPath,
      args: [program],
      env: {},
      fault: "step.write:2",
      folder,
    });
    const again = await runProgram({ command: process.execPath, args: [program], env: {} });
    expect(again.exitCode).toBe(0);
    expect(again.stdout.trim()).toBe("finished");
  });

  it("refuses when the program finishes without reaching the named point", async () => {
    const program = writeProgram("missed");
    await expect(
      runUntilFault({
        command: process.execPath,
        args: [program],
        env: {},
        fault: "step.read:9",
        folder,
      }),
    ).rejects.toThrow(/ERR_FAULT_NOT_REACHED/);
  });

  it("works for a Rust program that follows the same variables", async () => {
    const source = join(folder, "fault.rs");
    writeFileSync(
      source,
      [
        "use std::env;",
        "use std::fs::OpenOptions;",
        "use std::io::Write;",
        'extern "C" { #[link_name = "kill"] fn c_kill(pid: i32, signal: i32) -> i32; }',
        "fn fault(name: &str, seen: &mut u32) {",
        '    let spec = match env::var("HARNESS_FAULT") { Ok(v) => v, Err(_) => return };',
        "    let (wanted, count) = match spec.split_once(':') {",
        "        Some((n, c)) => (n.to_string(), c.parse::<u32>().unwrap_or(1)),",
        "        None => (spec.clone(), 1),",
        "    };",
        "    if wanted != name { return; }",
        "    *seen += 1;",
        "    if *seen != count { return; }",
        '    if let Ok(marker) = env::var("HARNESS_FAULT_MARKER") {',
        '        let mut file = OpenOptions::new().create(true).append(true).open(marker).expect("marker");',
        '        writeln!(file, "{{\\"fault\\":\\"{}\\",\\"count\\":{},\\"pid\\":{}}}", name, seen, std::process::id()).expect("write");',
        "    }",
        "    unsafe { c_kill(std::process::id() as i32, 9) };",
        "}",
        "fn main() {",
        "    let mut seen = 0u32;",
        '    for _ in 0..3 { fault("step.read", &mut seen); fault("step.write", &mut seen); }',
        '    println!("finished");',
        "}",
      ].join("\n"),
    );
    const binary = join(folder, "fault-rust");
    const compiled = spawnSync("rustc", ["-O", source, "-o", binary], { encoding: "utf8" });
    if (compiled.status !== 0) throw new Error(`rustc failed: ${compiled.stderr}`);
    const result = await runUntilFault({
      command: binary,
      args: [],
      env: {},
      fault: "step.write:2",
      folder,
    });
    expect(result).toEqual({ at: "step.write", count: 2, signal: "SIGKILL" });
    const again = await runProgram({ command: binary, args: [], env: {} });
    expect(again.stdout.trim()).toBe("finished");
  });

  it("works for a program in another language that follows the same variables", async () => {
    const script = join(folder, "fault.py");
    writeFileSync(
      script,
      [
        "import json, os, signal, sys",
        "name, _, count = os.environ.get('HARNESS_FAULT', '').partition(':')",
        "seen = int(os.environ.get('SEEN', '0')) + 1",
        "if name == 'py.step' and seen == int(count or 1):",
        "    with open(os.environ['HARNESS_FAULT_MARKER'], 'a', encoding='utf-8') as out:",
        "        out.write(json.dumps({'fault': name, 'count': seen, 'pid': os.getpid()}) + '\\n')",
        "    os.kill(os.getpid(), signal.SIGKILL)",
        "print('done')",
      ].join("\n"),
    );
    const result = await runUntilFault({
      command: "python3.12",
      args: [script],
      env: {},
      fault: "py.step",
      folder,
    });
    expect(result).toEqual({ at: "py.step", count: 1, signal: "SIGKILL" });
  });
});

describe("the proof of a fault", () => {
  const real = writeOnce("real", (module) => [
    `import { defineFaultPoint, faultPoint } from ${module};`,
    `defineFaultPoint("step.write", "writes the output");`,
    `faultPoint("step.write");`,
  ]);
  const killedElsewhere = writeOnce("elsewhere", () => [`process.kill(process.pid, "SIGKILL");`]);
  const hangs = writeOnce("hangs", () => [`setInterval(() => {}, 1000);`]);

  function writeOnce(name: string, lines: (module: string) => string[]): () => string {
    return () => {
      const path = join(folder, `${name}.mjs`);
      writeFileSync(path, lines(JSON.stringify(faultModule)).join("\n"));
      return path;
    };
  }

  function until(program: string, extra: Partial<FaultRunOptions> = {}): Promise<FaultRunResult> {
    return runUntilFault({
      command: process.execPath,
      args: [program],
      env: {},
      fault: "step.write",
      folder,
      ...extra,
    });
  }

  it("does not take the proof of an earlier run in the same folder", async () => {
    await expect(until(real())).resolves.toMatchObject({ at: "step.write" });
    await expect(until(killedElsewhere())).rejects.toMatchObject({ code: "ERR_FAULT_UNPROVEN" });
  });

  it("calls a timeout a timeout, also after an earlier proof", async () => {
    await until(real());
    await expect(until(hangs(), { timeoutMs: 300 })).rejects.toMatchObject({
      code: "ERR_FAULT_TIMEOUT",
    });
  });

  /** A program that lies: it writes this proof and then kills itself. */
  function lying(proof: string): string {
    const path = join(folder, "lying.mjs");
    writeFileSync(
      path,
      [
        `import { appendFileSync } from "node:fs";`,
        `const pid = process.pid;`,
        `appendFileSync(process.env.HARNESS_FAULT_MARKER, ${proof});`,
        `process.kill(pid, "SIGKILL");`,
      ].join("\n"),
    );
    return path;
  }

  it.each([
    ["the wrong time", "JSON.stringify({ fault: 'step.write', count: 1, pid }) + '\\n'"],
    ["another point", "JSON.stringify({ fault: 'step.read', count: 3, pid }) + '\\n'"],
    ["another process", "JSON.stringify({ fault: 'step.write', count: 3, pid: 1 }) + '\\n'"],
    ["no process", "JSON.stringify({ fault: 'step.write', count: 3 }) + '\\n'"],
    ["half a line", `'{"fault":"step.wr'`],
  ])("refuses a proof that names %s", async (_title, proof) => {
    await expect(until(lying(proof), { fault: "step.write:3" })).rejects.toMatchObject({
      code: "ERR_FAULT_UNPROVEN",
    });
  });

  it("says how a program ended that stopped another way", async () => {
    const path = join(folder, "exit.mjs");
    writeFileSync(path, "process.exit(3);");
    await expect(until(path)).rejects.toThrow(/ERR_FAULT_OTHER_EXIT.*exit 3/);
  });

  it("leaves no folder behind when none was given", async () => {
    const own = join(folder, "tmp");
    mkdirSync(own);
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = own;
    try {
      const { folder: _none, ...rest } = { folder };
      await runUntilFault({
        command: process.execPath,
        args: [real()],
        env: {},
        fault: "step.write",
        ...rest,
      });
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    expect(readdirSync(own)).toEqual([]);
  });
});

describe("running a program", () => {
  it("ends at its time limit although a grandchild holds the pipes, and stops that one too", async () => {
    const pidFile = join(folder, "pid");
    const started = performance.now();
    const run = await runProgram({
      command: "/bin/sh",
      args: ["-c", `sleep 30 & echo $! > ${pidFile}; echo here; wait`],
      env: {},
      timeoutMs: 400,
    });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(run).toMatchObject({ timedOut: true, signal: "SIGKILL", stdout: "here\n" });
    // A stopped program is gone once the system has collected it, a moment after its end.
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(/ESRCH/), 60_000);
  });

  it("does not wait for a grandchild after the program itself has ended", async () => {
    const pidFile = join(folder, "pid");
    const started = performance.now();
    const run = await runProgram({
      command: "/bin/sh",
      args: ["-c", `sleep 30 & echo $! > ${pidFile}; echo here`],
      env: {},
    });
    const grandchild = Number(readFileSync(pidFile, "utf8"));
    try {
      expect(performance.now() - started).toBeLessThan(5000);
      expect(run).toMatchObject({ exitCode: 0, timedOut: false, stdout: "here\n" });
      // It lives on: a crash test must see what a dead program leaves behind.
      expect(process.kill(grandchild, 0)).toBe(true);
    } finally {
      process.kill(grandchild, "SIGKILL");
    }
  });

  it("names a program that does not exist with a stable code", async () => {
    await expect(
      runProgram({ command: join(folder, "nothing"), args: [], env: {} }),
    ).rejects.toMatchObject({ code: "ERR_PROGRAM_START" });
  });

  it("puts a Node program under the guard that is on top", async () => {
    const own = installEgressGuard({
      allowLoopbackPorts: [],
      reportFile: join(folder, "attempts.jsonl"),
    });
    try {
      const path = join(folder, "tries.mjs");
      writeFileSync(path, "await fetch('http://192.0.2.1:9/').catch((e) => console.log(e.code));");
      const run = await runProgram({ command: process.execPath, args: [path], env: {} });
      expect(run.stdout.trim()).toBe("ERR_EGRESS_BLOCKED");
      expect(own.takeAttempts()).toEqual([expect.objectContaining({ host: "192.0.2.1" })]);
    } finally {
      own.uninstall();
    }
  });
});
