/**
 * Everything on this computer that can use the network (plan §16.3): one row for each, with the switch that decides it, its default,
 * where it connects, what it sends, and how to switch it off. The page of the privacy settings and `GET /network` read this table, and
 * `docs/NETWORK.md` (M8.3) is written out of it, so nothing is typed twice. A file that opens a connection and no row names it fails
 * the test in packages/cli/test/work/network.test.ts.
 *
 * The words of a row are in both languages on the page, under the same key as the row's `id`.
 */
import { readModels } from "../models/settings.ts";
import { type FeatureFlag, RADAR } from "./flags.ts";

/** Where a row connects, in one word: the address of a model provider, a feed of the net, or this computer only. */
export type Reach = "provider" | "feeds" | "this_computer";

/** When the row connects: by its switch, when a person asks, or only in a test. */
export type Default = "off" | "when_asked" | "by_setting" | "tests_only";

export interface NetworkRow {
  /** The key of the row: the page's words are under it. Never changed once a page shows it. */
  readonly id: string;
  /** The files that open a connection, as paths of the repository. The test reads each of them. */
  readonly files: readonly string[];
  /** The switch or the setting file that decides it, by its name; null when no switch decides it. */
  readonly setting: string | null;
  readonly default: Default;
  readonly reach: Reach;
  /** Whether a person can switch it off, and how (the words of the page say how). */
  readonly canBeOff: boolean;
}

export const NETWORK_ROWS: readonly NetworkRow[] = [
  {
    id: "model_provider",
    files: ["crates/harness-kernel/src/provider/transport.rs"],
    setting: "config/models.json",
    default: "by_setting",
    reach: "provider",
    canBeOff: true,
  },
  {
    id: "local_model_probe",
    files: ["packages/cli/src/models/ask-port.ts"],
    setting: "ask_ports",
    default: "when_asked",
    reach: "this_computer",
    canBeOff: true,
  },
  {
    id: "model_measure",
    files: ["packages/router/src/profiles/facts.ts"],
    setting: null,
    default: "when_asked",
    reach: "provider",
    canBeOff: true,
  },
  {
    id: "memory_embedding",
    files: ["python/harness_memory/search/embedding.py"],
    setting: null,
    default: "off",
    reach: "this_computer",
    canBeOff: true,
  },
  {
    id: "speech_server",
    files: ["python/harness_voice/hearing.py"],
    setting: null,
    default: "off",
    reach: "this_computer",
    canBeOff: true,
  },
  {
    id: "radar_feeds",
    files: ["python/harness_evolve/radar/http.py"],
    setting: RADAR,
    default: "off",
    reach: "feeds",
    canBeOff: true,
  },
  {
    id: "sandbox_bridge",
    files: ["crates/harness-trust/src/sandbox/bridge.rs"],
    setting: null,
    default: "off",
    reach: "this_computer",
    canBeOff: false,
  },
  {
    id: "gateway_test_double",
    files: ["packages/gateways/src/core/mock-transport.ts"],
    setting: null,
    default: "tests_only",
    reach: "this_computer",
    canBeOff: false,
  },
  {
    id: "studio_page",
    files: ["apps/web/src/api/client.ts", "apps/web/src/run/stream.ts"],
    setting: null,
    default: "off",
    reach: "this_computer",
    canBeOff: false,
  },
];

/** A reach that is outside this computer: the page says it in its own words. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Whether a row is on now: it may connect at this moment, because its switch says so or a provider of the file is outside this
 * computer. A row that connects only when a person asks is never on now by itself.
 */
export async function onNowOf(
  appHome: string,
  flags: readonly FeatureFlag[],
): Promise<Readonly<Record<string, boolean>>> {
  const models = await readModels(appHome);
  const outside = models.providers.some(({ base_url }) => {
    try {
      return !LOOPBACK.has(new URL(base_url).hostname);
    } catch {
      // A provider whose address cannot be read may still connect, so it counts as outside.
      return true;
    }
  });
  const radar = flags.some(
    (row) => row.flag_id === RADAR && row.value.kind === "switch" && row.value.value,
  );
  return {
    model_provider: outside,
    radar_feeds: radar,
  };
}
