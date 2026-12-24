/** The played models of a task behind their addresses, and the files in which an owner writes them down. */
import type { Cassette } from "../../../packages/testkit/src/index.ts";
import { ExperimentError } from "./errors.ts";
import { type Home, writeConfig } from "./home.ts";
import { type ModelServer, type PlayedCall, startModelServer } from "./model-server.ts";
import type { SharedSettings } from "./settings.ts";

export type Servers = ReadonlyMap<string, ModelServer>;

/** `opened` gets the end of each server as soon as it stands, so that a failure of the next one leaves nothing behind. */
export async function startModels(
  { models, pace, sentTo }: SharedSettings,
  recording: { readonly task: string; readonly models: ReadonlyMap<string, Cassette> },
  opened: (() => Promise<unknown>)[],
): Promise<Servers> {
  const servers = new Map<string, ModelServer>();
  for (const [model, { context_window }] of models) {
    const cassette = recording.models.get(model);
    if (cassette === undefined)
      throw new ExperimentError(
        "ERR_RECORDING_MISSING",
        `the recording of ${recording.task} has no model ${model}`,
      );
    const server = await startModelServer({
      ...{ model, cassette, contextWindow: context_window },
      ...(pace === null ? {} : { pace }),
      ...(sentTo === null ? {} : { sentTo }),
    });
    opened.push(() => server.close());
    servers.set(model, server);
  }
  return servers;
}

/** All requests so far, of all models. */
export const callsOf = (servers: Servers): readonly PlayedCall[] =>
  [...servers.values()].flatMap((server) => server.calls);

/** The played models have made-up prices, and nothing may cost money before the owner has allowed it. No real money stands behind this. */
const ALLOWED_USD = 5;

/** The files that an owner writes. The played models stand in them like every other server of this computer. */
export function setUp(
  home: Pick<Home, "path">,
  { models, defaultModel, routing }: Pick<SharedSettings, "models" | "defaultModel" | "routing">,
  servers: Servers,
  allowedUsd: number = ALLOWED_USD,
): void {
  const providers = [...models].map(([id, { context_window, max_output_tokens, price }]) => ({
    ...{ id, dialect: "openai", base_url: `${servers.get(id)?.url}/v1` },
    models: [{ id, context_window, max_output_tokens, price }],
  }));
  writeConfig(home.path, "limits.json", { day: { max_cost_usd: allowedUsd } });
  writeConfig(home.path, "models.json", {
    default: nameOf(defaultModel),
    providers,
    ...(routing.length === 0
      ? {}
      : { routing: { models: routing.map(nameOf), prefer: "economy" } }),
  });
}

/** `PROVIDER/MODEL`. Each played model stands behind a server of its own with the same name. */
export const nameOf = (model: string): string => `${model}/${model}`;
