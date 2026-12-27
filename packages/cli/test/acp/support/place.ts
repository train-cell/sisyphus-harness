/** A home with the server for editors switched on, and the editors of a test, which are closed at its end. */
import { expect } from "vitest";
import { flat } from "../../support/team.ts";
import { Workshop } from "../../support/workshop.ts";
import { type AcpError, Editor } from "./editor.ts";

export const flagIn = async (shop: Workshop, flag: string, state: "on" | "off") => {
  const set = await shop.cli(["flags", "set", flag, state]);
  expect(set.exit, flat(set)).toBe(0);
};

export class Editors {
  readonly shop: Workshop;
  #open: Editor[] = [];

  private constructor(shop: Workshop) {
    this.shop = shop;
  }

  static async open(turns: unknown[]): Promise<Editors> {
    const shop = await Workshop.open();
    await shop.scene(turns);
    await flagIn(shop, "acp.enabled", "on");
    return new Editors(shop);
  }

  /** An editor that has opened the project of the scene. */
  async one(...words: string[]): Promise<Editor> {
    const { env, root } = this.shop;
    const editor = new Editor({ env, cwd: root }, words);
    this.#open.push(editor);
    await editor.starts();
    return editor;
  }

  /** Every editor of the test is closed, and its program ends well. */
  async close(): Promise<void> {
    for (const one of this.#open.splice(0)) {
      const end = await one.closes();
      if (!one.child.killed) expect(end, one.notes).toBe(0);
    }
  }

  /** The runs of a conversation, the newest one first. */
  async runsOf(session_id: string) {
    return (await this.shop.at.system.call("run.list", { session_id, limit: 50 })).runs;
  }
}

/** Why something was refused. */
export const refusal = (work: Promise<unknown>): Promise<AcpError> =>
  work.then(
    () => {
      throw new Error("it was not refused");
    },
    (error: AcpError) => error,
  );
