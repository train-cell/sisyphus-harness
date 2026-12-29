/**
 * Everything on this computer that can use the network (plan §16.3): one row for each, with the switch that decides it, its default,
 * where it connects, what it sends, and how to switch it off. The page of the privacy settings and `GET /network` read this table, and
 * `docs/NETWORK.md` (M8.3) is written out of it, so nothing is typed twice. A file that opens a connection, or that waits for one, and
 * that no row names fails the test in packages/cli/test/work/network.test.ts.
 *
 * The words of a row are in both languages on the page, under the same key as the row's `id`.
 *
 * What is not here does not exist: the harness looks for no updates and sends no report of a mistake. A command of a run and a hook have
 * no network at all, because their sandbox has none.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SSH_FLAG } from "@harness/backends";
import type { SiteNetworkRow, SiteToolServer } from "@harness/bff";
import { GATEWAY_FLAGS } from "@harness/gateways";
import { OWN_TOOL_FLAGS } from "@harness/tools";
import { isLoopback, readModels } from "../models/settings.ts";
import { collectorIn } from "../trace/place.ts";
import { FILE as TELEMETRY_FILE } from "../trace/words.ts";
import { type FeatureFlag, RADAR, WHATSAPP } from "./flags.ts";

export type NetworkRow = Omit<SiteNetworkRow, "on_now" | "host">;

export const NETWORK_ROWS: readonly NetworkRow[] = [
  {
    id: "model_provider",
    files: [
      "crates/harness-kernel/src/provider/transport.rs",
      // Which proxy of a company it goes through, if the person has written one down.
      "crates/harness-kernel/src/provider/company.rs",
      "packages/runtime/src/providers/transport.ts",
      // Before the work of a night it opens a connection to the server of the model and closes it again, without a word.
      "python/harness_evolve/night/hands.py",
    ],
    setting: "config/models.json",
    default: "by_setting",
    reach: "provider",
    canBeOff: true,
  },
  {
    id: "tool_servers",
    files: [
      "packages/mcp/src/connection.ts",
      // Through the proxy of a company, if the person has written one down.
      "packages/cli/src/work/company-fetch.ts",
      // Where the person has signed in, the kernel carries the messages, because it alone has the token.
      "crates/harness-kernel/src/provider/transport.rs",
    ],
    setting: "config/mcp.json",
    default: "by_setting",
    reach: "tool_server",
    canBeOff: true,
  },
  {
    // It asks the server and the place that gives its tokens, and waits on this computer for the page to come back.
    id: "tool_server_sign_in",
    files: ["packages/mcp/src/sign-in.ts", "packages/cli/src/work/company-fetch.ts"],
    setting: "mcp signin",
    default: "by_command",
    reach: "tool_server",
    canBeOff: true,
  },
  {
    // It opens no connection of ours. The program that it starts is no part of the harness, and nothing holds it back.
    id: "tool_programs",
    files: ["packages/mcp/src/program.ts"],
    setting: "config/mcp.json",
    default: "by_setting",
    reach: "anywhere",
    canBeOff: true,
  },
  {
    // It opens no connection of ours either: the git of this computer fetches one commit, only from the address that the person has just seen.
    id: "plugin_address",
    files: ["packages/cli/src/plugins/fetch.ts"],
    setting: "plugin get",
    default: "by_command",
    reach: "repository",
    canBeOff: true,
  },
  {
    // The kernel sends the steps of one run, after a yes of the person for that one run (decision D72).
    id: "trace_export",
    files: ["crates/harness-kernel/src/provider/transport.rs"],
    setting: TELEMETRY_FILE,
    default: "by_setting",
    reach: "collector",
    canBeOff: true,
  },
  {
    // What talks to WhatsApp is a library of somebody else, which the person installs. It is no part of the harness, and the first file loads
    // it from its one place. The second one fetches the sound of a note from the played WhatsApp of the tests, on this computer. The third one
    // shows one page to the browser of the harness while it takes the picture for `/screenshot`: only on this computer, under a name of chance.
    id: "whatsapp",
    files: [
      "packages/gateways/src/whatsapp/loader.ts",
      "packages/cli/src/gateway/voice.ts",
      "packages/cli/src/gateway/screen.ts",
    ],
    setting: WHATSAPP.flag_id,
    default: "off",
    reach: "anywhere",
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
    id: "browser",
    // The second one asks the proxy of a company for the way, when there is one.
    files: ["packages/browser/src/door.ts", "packages/browser/src/onward.ts"],
    setting: OWN_TOOL_FLAGS.browser.flag_id,
    default: "off",
    reach: "allowed_hosts",
    canBeOff: true,
  },
  {
    // The same door and the same yes as the browser's. Of its own it has the search service of the person.
    id: "web_pages",
    files: [
      "packages/browser/src/reader.ts",
      "packages/browser/src/onward.ts",
      "packages/cli/src/work/web.ts",
      "packages/cli/src/work/company.ts",
    ],
    setting: OWN_TOOL_FLAGS.web.flag_id,
    default: "off",
    reach: "allowed_hosts",
    canBeOff: true,
  },
  {
    id: "other_computers",
    files: ["crates/harness-trust/src/sandbox/relay.rs"],
    setting: SSH_FLAG.flag_id,
    default: "off",
    reach: "stored_computers",
    canBeOff: true,
  },
  {
    id: "home_network",
    // The page of the phone asks only the server that it came from.
    files: [
      "packages/bff/src/server.ts",
      "apps/web/src/mobile/api.ts",
      "apps/web/src/mobile/stream.ts",
      "apps/web/src/mobile/sw.js",
      "apps/web/src/mobile/trust.ts",
    ],
    setting: "--home-lan",
    default: "by_command",
    reach: "home_network",
    canBeOff: true,
  },
  {
    id: "studio_page",
    files: [
      "packages/bff/src/server.ts",
      "packages/bff/src/stream/socket.ts",
      "apps/web/src/api/client.ts",
      "apps/web/src/run/stream.ts",
      "apps/desktop/core/src/session.rs",
    ],
    setting: null,
    default: "by_command",
    reach: "this_computer",
    canBeOff: true,
  },
  {
    id: "local_api",
    files: ["packages/gateways/src/core/listen.ts"],
    setting: GATEWAY_FLAGS.api.flag_id,
    default: "off",
    reach: "this_computer",
    canBeOff: true,
  },
  {
    id: "webhooks",
    files: ["packages/gateways/src/core/listen.ts"],
    setting: GATEWAY_FLAGS.webhooks.flag_id,
    default: "off",
    reach: "this_computer",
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
    id: "model_facts",
    files: ["packages/router/src/profiles/facts.ts", "packages/cli/src/models/ask-port.ts"],
    setting: "config/models.json",
    default: "by_setting",
    reach: "this_computer",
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
    setting: "config/voice.json",
    default: "off",
    reach: "this_computer",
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
    id: "test_tools",
    files: ["packages/gateways/src/core/mock-transport.ts", "packages/testkit/src/demo/probe.ts"],
    setting: null,
    default: "tests_only",
    reach: "this_computer",
    canBeOff: false,
  },
];

/** An address that cannot be read may still connect somewhere, so it counts as outside. */
const isOutside = (address: string): boolean =>
  !URL.canParse(address) || !isLoopback(new URL(address));

/**
 * The table as it stands at this moment. `on_now`: the row may connect without a further word of the person, because its switch is on, its
 * setting is there or its program runs. Null when the row waits for a person or a test each time, so there is no "now" of it. When every
 * provider is on this computer, the row of the providers says so. The export of traces waits each time, too: once a file is there for it,
 * its row has no "now", and it has a host when that file counts.
 */
export async function networkNow(
  appHome: string,
  flags: readonly FeatureFlag[],
  servers: readonly Pick<SiteToolServer, "kind" | "runs" | "is_hidden">[],
): Promise<readonly SiteNetworkRow[]> {
  const { providers } = await readModels(appHome);
  const collector = await collectorIn(appHome);
  const telemetry = typeof collector === "string" ? null : collector;
  const isOn = (id: string) =>
    flags.some(({ flag_id, value }) => flag_id === id && value.kind === "switch" && value.value);
  const counting = servers.filter(({ is_hidden }) => !is_hidden);
  const addresses = counting.filter(({ kind }) => kind === "http");
  const now: Readonly<Record<string, boolean>> = {
    model_provider: providers.length > 0,
    // Only a server on this computer is asked who its model is.
    model_facts: providers.some(({ base_url }) => !isOutside(base_url)),
    tool_servers: addresses.length > 0,
    tool_programs: counting.length > addresses.length,
    whatsapp: isOn(WHATSAPP.flag_id),
    radar_feeds: isOn(RADAR),
    // The switch opens no way yet: each host still waits for a yes in its run.
    browser: isOn(OWN_TOOL_FLAGS.browser.flag_id),
    web_pages: isOn(OWN_TOOL_FLAGS.web.flag_id),
    // The same here: each command still waits for a yes, and without a stored computer there is none to reach.
    other_computers: isOn(SSH_FLAG.flag_id),
    local_api: isOn(GATEWAY_FLAGS.api.flag_id),
    webhooks: isOn(GATEWAY_FLAGS.webhooks.flag_id),
    speech_server: await hasSpeechServer(appHome),
    // Whoever reads this has the page open.
    studio_page: true,
  };
  const isHere: Readonly<Record<string, boolean>> = {
    provider: !providers.some(({ base_url }) => isOutside(base_url)),
    tool_server: !addresses.some(({ runs }) => isOutside(runs)),
  };
  return NETWORK_ROWS.map((row) => {
    if (row.id === "trace_export")
      return {
        ...row,
        reach: telemetry?.isHere === true ? "this_computer" : row.reach,
        on_now: collector === "none" ? false : null,
        host: telemetry?.host ?? null,
      };
    const on_now =
      row.default === "when_asked" || row.default === "tests_only" ? null : (now[row.id] ?? false);
    return {
      ...row,
      reach: on_now === true && isHere[row.reach] === true ? "this_computer" : row.reach,
      on_now,
      host: null,
    };
  });
}

/** Whether the voice has a server for the speech. The file is the voice program's own, and one that it cannot read has no server that works. */
async function hasSpeechServer(appHome: string): Promise<boolean> {
  try {
    const file = await readFile(join(appHome, "config", "voice.json"), "utf8");
    const { hearing } = JSON.parse(file) as { readonly hearing?: readonly { kind?: string }[] };
    return (
      Array.isArray(hearing) &&
      hearing.some((one: { kind?: string } | null) => one?.kind === "server")
    );
  } catch {
    // intentionally ignored: without a file, or with a broken one, the voice asks no server, and the page of the voice says why
    return false;
  }
}
