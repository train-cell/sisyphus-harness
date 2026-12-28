/** `/compact WORDS`: the words of a wish come back with it, in the order of the wishes and bounded in letters (M1.9 f-terminal §3). The real kernel. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { MOST_WISH_LETTERS, ShortenWishes } from "../../src/interaction/shorten.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";

let at: KernelHome;
let made = 0;
const fresh = () => `wish-${Date.now()}-${++made}`;

beforeAll(async () => {
  at = await kernelHome();
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

describe("the words that come with a wish", () => {
  it("has no words when none were typed, as it was before", async () => {
    const wishes = new ShortenWishes(at.system, fresh());
    await wishes.ask(fresh());
    const { ids, words } = await wishes.wanted();
    expect(ids).toHaveLength(1);
    expect(words).toBe("");
  });

  it("gives the words of the wishes that wait, in the order they came, and takes them away once done", async () => {
    const session = fresh();
    const wishes = new ShortenWishes(at.system, session);
    await wishes.ask(fresh(), "Κράτα το src/a.py");
    await wishes.ask(fresh(), "και τον αριθμό 42");
    const { ids, words } = await wishes.wanted();
    expect(ids).toHaveLength(2);
    expect(words).toBe("Κράτα το src/a.py\nκαι τον αριθμό 42");
    await wishes.done(ids);
    expect(await wishes.wanted()).toEqual({ ids: [], words: "" });
  });

  it("keeps at most the most letters, counted in letters and not in bytes", async () => {
    const session = fresh();
    const wishes = new ShortenWishes(at.system, session);
    await wishes.ask(fresh(), "α".repeat(MOST_WISH_LETTERS + 500));
    // What the ledger keeps for the wish itself, not only what the summary reads back.
    const rows = await at.system.call("ledger.outbox_pending", {
      target: `shorten/${session}`,
      limit: 10,
    });
    const stored = rows[0]?.payload as unknown as { words: string } | undefined;
    expect([...(stored?.words ?? "")]).toHaveLength(MOST_WISH_LETTERS);
    const { words } = await wishes.wanted();
    expect([...words]).toHaveLength(MOST_WISH_LETTERS);
  });

  it("keeps at most the most letters together, when several wishes that wait add up to more", async () => {
    const wishes = new ShortenWishes(at.system, fresh());
    await wishes.ask(fresh(), "β".repeat(800));
    await wishes.ask(fresh(), "γ".repeat(800));
    const { words } = await wishes.wanted();
    expect([...words]).toHaveLength(MOST_WISH_LETTERS);
    expect(words.startsWith("β".repeat(800))).toBe(true);
  });

  it("keeps the words of one session apart from those of another", async () => {
    const mine = new ShortenWishes(at.system, fresh());
    const other = new ShortenWishes(at.system, fresh());
    await mine.ask(fresh(), "δικό μου");
    await other.ask(fresh(), "άλλου");
    expect((await mine.wanted()).words).toBe("δικό μου");
    expect((await other.wanted()).words).toBe("άλλου");
  });
});
