/** The model of a workshop, behind a server that can hand the words on to another computer. */
import { expect } from "vitest";
import { type NamedServer, nameServer } from "./named-server.ts";
import type { Said } from "./terminal.ts";
import type { Workshop } from "./workshop.ts";

const ID = "qwen3:8b";
/** What a server on another computer costs has to be known, or nothing is sent to it. */
const FREE = {
  ...{ input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 },
  as_of: "2026-12-01",
};
/** The name of the model, wherever it works. */
export const MODEL = `here/${ID}`;
export const FAR = "https://models.example:443";

export class TwoPlaces {
  readonly #shop: Workshop;
  readonly #named: NamedServer[] = [];

  constructor(shop: Workshop) {
    this.#shop = shop;
  }

  /**
   * What the model says from now on. `sendsOn` is the other computer to which its server hands the words. `orElse` is the computer of a
   * second model, to which a run may go when the first one is down.
   */
  async model(turns: unknown[], sendsOn: string | null = null, orElse: string | null = null) {
    const server = await this.#shop.modelSays(turns);
    await this.close();
    const provider = async (id: string, remote: string | null) => {
      const named = await nameServer(server, ID);
      named.remote = remote;
      this.#named.push(named);
      return {
        ...{ id, dialect: "openai", base_url: `${named.url}/v1` },
        models: [{ id: ID, context_window: 128_000, price: FREE }],
      };
    };
    const here = await provider("here", sendsOn);
    this.#shop.models(
      orElse === null
        ? { default: MODEL, providers: [here] }
        : {
            ...{ default: MODEL, providers: [here, await provider("there", orElse)] },
            routing: { models: [MODEL, `there/${ID}`], local_only: false },
          },
    );
    return server;
  }

  async ran(
    words: readonly string[],
    around: Parameters<Workshop["cli"]>[1] = {},
    exit = 0,
  ): Promise<{ run_id: string; session_id: string; said: Said }> {
    const said = await this.#shop.cli(["run", "--json", ...words], around);
    expect(said.exit, said.err).toBe(exit);
    const { run_id } = said.json() as { run_id: string };
    const { runs } = await this.#shop.at.system.call("run.list", { limit: 50 });
    const found = runs.find((one) => one.run_id === run_id);
    return { run_id, session_id: found?.session_id ?? "", said };
  }

  async close(): Promise<void> {
    for (const named of this.#named.splice(0)) await named.close();
  }
}
