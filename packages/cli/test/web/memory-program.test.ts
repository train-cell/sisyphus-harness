/**
 * The page keeps one memory program for its searches and notes (plan §13): the first question starts it, the next questions go to the same
 * one, a program that is killed is started again by the next question, and no program is left when the page ends, also after SIGTERM.
 * The programs are found by their command line, which names the app home of this test; nothing here is replaced.
 */
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

const PROJECT = "proj-lifetime";
const HOUR = "2026-12-01T10:00:00.000Z";

/** The process ids of the memory programs that run for this app home. */
function programsOf(home: string): number[] {
  const listed = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  return listed
    .split("\n")
    .filter((line) => line.includes("harness_memory") && line.includes(home))
    .map((line) => Number(line.trim().split(/\s+/)[0]));
}

async function until(test: () => boolean, within = 10_000): Promise<void> {
  const stop = Date.now() + within;
  while (!test() && Date.now() < stop) await new Promise((done) => setTimeout(done, 50));
}

let shop: Workshop;
let page: Awaited<ReturnType<typeof startPage>>;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: false });
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  mkdirSync(join(shop.at.home, "memory", "10_episodic"), { recursive: true });
  writeFileSync(
    join(shop.at.home, "memory", "10_episodic", "θύρα.md"),
    `---\nid: note-door\nproject: ${PROJECT}\norigin: user\nvalid_from: ${HOUR}\ntitle: Θύρα\n---\nη θύρα είναι 8080\n`,
  );
  page = await startPage(shop);
  ask = await signedIn(page);
}, 120_000);

afterAll(async () => {
  await stopPages();
  await shop.close();
});

const search = async () => {
  const response = await ask(
    `/api/v1/memory/search?project_id=${PROJECT}&q=${encodeURIComponent("θύρα")}`,
  );
  return {
    status: response.status,
    data: ((await response.json()) as { data: { worker: { available: boolean } } }).data,
  };
};

describe("the memory program of the page", () => {
  it("one program answers the questions, and a program that is killed is started again by the next question", async () => {
    expect(await search()).toMatchObject({ status: 200, data: { worker: { available: true } } });
    const first = programsOf(shop.at.home);
    expect(first).toHaveLength(1);
    expect(await search()).toMatchObject({ status: 200, data: { worker: { available: true } } });
    expect(programsOf(shop.at.home)).toEqual(first);
    // A real kill of the program that the page started.
    process.kill(first[0] ?? 0, "SIGKILL");
    await until(() => programsOf(shop.at.home).length === 0);
    expect(await search()).toMatchObject({ status: 200, data: { worker: { available: true } } });
    const second = programsOf(shop.at.home);
    expect(second).toHaveLength(1);
    expect(second[0]).not.toBe(first[0]);
  }, 120_000);

  it("no program is left when the page ends, also after SIGTERM", async () => {
    expect(await search()).toMatchObject({ status: 200 });
    expect(programsOf(shop.at.home)).toHaveLength(1);
    page.child.kill("SIGTERM");
    await until(() => page.child.exitCode !== null || page.child.signalCode !== null);
    await until(() => programsOf(shop.at.home).length === 0);
    expect(programsOf(shop.at.home)).toEqual([]);
  }, 120_000);
});
