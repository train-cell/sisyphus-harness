/**
 * The command that says yes or no to a journey can say no (plan §16.4). The small journey that `docs/guides/CONTRIBUTE.md` shows is copied twice, as
 * somebody would do it, and in one copy the person looks for a word that the page does not have. The program of the tests is started as in the guide.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const WEB = fileURLToPath(new URL("../", import.meta.url));
const SCRATCH = fileURLToPath(new URL("../../../.cache/check/", import.meta.url));
const PROGRAM = createRequire(import.meta.url).resolve("@playwright/test/cli");
const JOURNEY = readFileSync(join(WEB, "e2e/journey.spec.ts"), "utf8");

let folder: string;
test.beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  folder = mkdtempSync(join(SCRATCH, "journey-"));
  // The same settings, for the journeys of this folder alone. The page is built already.
  const settings = { testDir: folder, outputDir: join(folder, "out") };
  writeFileSync(
    join(folder, "playwright.config.ts"),
    `import config from ${JSON.stringify(join(WEB, "playwright.config.ts"))};
export default { ...config, ...${JSON.stringify(settings)}, globalSetup: undefined };\n`,
  );
});
test.afterAll(() => rmSync(folder, { recursive: true, force: true }));

function run(): Promise<{ exit: number | null; said: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [PROGRAM, "test", "-c", folder], { cwd: folder });
    let said = "";
    for (const pipe of [child.stdout, child.stderr])
      pipe.on("data", (piece) => {
        said += String(piece);
      });
    child.on("exit", (exit) => done({ exit, said }));
  });
}

test("a journey that the page does not make is refused, and the same one that it makes is not", async () => {
  const copy = JOURNEY.replaceAll("./support/", `${join(WEB, "e2e/support")}/`);
  const wrong = copy.replaceAll('name: "English"', 'name: "Klingon"');
  expect(wrong).not.toBe(copy);
  writeFileSync(join(folder, "right.spec.ts"), copy);
  const yes = await run();
  expect(yes.exit, yes.said).toBe(0);

  writeFileSync(join(folder, "wrong.spec.ts"), wrong);
  const no = await run();
  expect(no.exit, no.said).toBe(1);
  expect(no.said).toContain("Klingon");
  expect(no.said).toMatch(/1 failed[\s\S]*1 passed/);
});
