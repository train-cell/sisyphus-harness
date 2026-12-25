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
  #named: NamedServer | null = null;

  constructor(shop: Workshop) {
    this.#shop = shop;
  }

  /** What the model says from now on. `sendsOn` is the other computer to which its server hands the words. */
  async model(turns: unknown[], sendsOn: string | null = null) {
    const server = await this.#shop.modelSays(turns);
    await this.close();
    this.#named = await nameServer(server, ID);
    this.#named.remote = sendsOn;
    const provider = {
      ...{ id: "here", dialect: "openai", base_url: `${this.#named.url}/v1` },
      models: [{ id: ID, context_window: 128_000, price: FREE }],
    };
    this.#shop.models({ default: MODEL, providers: [provider] });
    return server;
  }

  async ran(
    words: readonly string[],
    around: Parameters<Workshop["cli"]>[1] = {},
  ): Promise<{ run_id: string; session_id: string; said: Said }> {
    const said = await this.#shop.cli(["run", "--json", ...words], around);
    expect(said.exit, said.err).toBe(0);
    const { run_id } = said.json() as { run_id: string };
    const { runs } = await this.#shop.at.system.call("run.list", { limit: 50 });
    const found = runs.find((one) => one.run_id === run_id);
    return { run_id, session_id: found?.session_id ?? "", said };
  }

  async close(): Promise<void> {
    await this.#named?.close();
    this.#named = null;
  }
}
