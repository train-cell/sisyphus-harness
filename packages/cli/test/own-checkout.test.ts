/**
 * A run of the harness on a checkout of the harness itself. `node_modules/` is Ring 0 there, because the kernel starts programs that load
 * from it (decision D55), so no command writes into it. The tests of the checkout have to work all the same, with the plain command.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { cpSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { bash, Workshop } from "./support/workshop.ts";

const REPO = join(import.meta.dirname, "../../..");
let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** What a checkout needs for its tests, in the project of the scene. The packages are the real ones, each by a link. */
function checkout(): void {
  const config = readdirSync(REPO).filter((name) => name.startsWith("vitest.config."));
  const guard = ["packages/testkit/src/egress", "packages/testkit/src/errors.ts"];
  for (const name of ["policy/ring0.toml", ...guard, ...config])
    cpSync(join(REPO, name), shop.inProject(name), { recursive: true });
  writeFileSync(shop.inProject("package.json"), `{ "type": "module" }\n`);
  mkdirSync(shop.inProject("node_modules/.bin"), { recursive: true });
  symlinkSync(
    realpathSync(join(REPO, "node_modules/vitest")),
    shop.inProject("node_modules/vitest"),
  );
  symlinkSync("../vitest/vitest.mjs", shop.inProject("node_modules/.bin/vitest"));
  mkdirSync(shop.inProject("packages/one/test"), { recursive: true });
  const test = `import { expect, it } from "vitest";\nit("μετράει", () => expect(1 + 1).toBe(2));\n`;
  writeFileSync(shop.inProject("packages/one/test/a.test.ts"), test);
}

it("starts the tests with the plain command and writes nothing into the packages", async () => {
  await shop.scene([says(text("."))]);
  checkout();
  const folders = [dirname(process.execPath), join(REPO, "node_modules")];
  const opened = await shop.cli(["sandbox", "open", ...folders, "--yes"]);
  expect(opened.exit, flat(opened)).toBe(0);
  const server = await shop.modelSays([
    bash("node_modules/.bin/vitest run"),
    says(text("Έτοιμο.")),
  ]);
  const ran = await shop.cli(["run", "Τρέξε τα τεστ", "--mode", "accept-edits"], {
    isTerminal: true,
    replies: [["Allow this once?", "y"]],
  });
  const last = server.player.requests.at(-1)?.request;
  const { messages } = (last ?? { messages: [] }) as { messages: { role: string; text: string }[] };
  const heard = messages.find(({ role }) => role === "tool")?.text;
  expect(heard, flat(ran)).toContain("[exit 0");
  expect(heard).toContain("1 passed");
  expect(readdirSync(shop.inProject("node_modules")).sort()).toEqual([".bin", "vitest"]);
});
