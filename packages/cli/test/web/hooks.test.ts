/**
 * The hooks through the page (plan §12): the page lists the hooks of the product and of the person as the `hooks` command does, each one
 * with its state, and whether hooks are switched on. Over the real kernel and the real `web` command; nothing runs here.
 */
import { listHooks } from "@harness/hooks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hookFolders } from "../../src/work/hook-places.ts";
import { signedIn, startPage, stopPages } from "../support/web-page.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
let ask: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  shop = await Workshop.open({ keepsSecrets: false });
  ask = await signedIn(await startPage(shop));
}, 120_000);

afterAll(async () => {
  await stopPages();
  await shop.close();
});

describe("the hooks through the page", () => {
  it("lists the same hooks, in the same states, as the command does, and says that hooks are switched off", async () => {
    const response = await ask("/api/v1/hooks");
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: { is_on: boolean; hooks: { hook_id: string; state: string; security: boolean }[] };
    };
    // The same reading as the command: the same folders, the same listing.
    const listed = await listHooks({
      appHome: shop.at.home,
      folders: [...hookFolders(shop.at.home)],
    });
    expect(data.hooks.map((hook) => hook.hook_id).sort()).toEqual(
      listed.map((hook) => hook.hook_id).sort(),
    );
    for (const hook of data.hooks) {
      const same = listed.find((found) => found.hook_id === hook.hook_id);
      expect(hook.state).toBe(same?.state);
      expect(typeof hook.security).toBe("boolean");
    }
    expect(data.is_on).toBe(false);
  }, 60_000);
});
