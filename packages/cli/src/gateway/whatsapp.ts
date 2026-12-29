/**
 * The WhatsApp channel, as the `gateway` command starts it (plan §13, H14). It is loaded only while the owner's switch is on, with the plugin,
 * whose folder can be removed.
 */
import { join } from "node:path";
import type { SystemClock } from "@harness/cron";
import {
  type ChannelTransport,
  GatewayError,
  type GatewayEvent,
  type GatewayMode,
  MOST_VOICE_BYTES,
  MockTransport,
  VoiceProgram,
} from "@harness/gateways";
import {
  answerWithTask,
  assertZeroExternalEgress,
  canonicalId,
  type LibraryModule,
  librarySocket,
  loadSocketLibrary,
  loggedNote,
  memoryPortOf,
  type OptionalPort,
  type OwnerRules,
  ownerRulesOf,
  PluginLog,
  pairedNumberAt,
  pairedSessionAt,
  pluginFolder,
  SocketTransport,
  seldomNoted,
  startWhatsapp,
  TRAITS,
  type WhatsAppChannel,
  type WhatsAppOptions,
} from "@harness/gateways/whatsapp";
import { BRAND, type KernelClient } from "@harness/protocol";
import type { MemoryProgram } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { messageOf } from "../cause.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import type { Io } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { recordNumbers } from "../web/numbers.ts";
import { projectsOfPhone } from "./phone-projects.ts";
import { phoneTasks } from "./phone-task.ts";
import { reviewPort } from "./review.ts";
import { screenOf } from "./screen.ts";
import { soundOf, speechSettingOf, voiceFlagsOf } from "./voice.ts";

/** Whether a phone is paired on this computer: then the library is used, unless the environment says something else. */
export const isPairedAt = (appHome: string): boolean =>
  pairedSessionAt(join(pluginFolder(appHome), "session"));

/**
 * The library's transport: the library is loaded from its one place (only when the switch is on, and only if it is there), the socket is made
 * over it with the session of this plugin, and the channel connects it when it starts.
 */
async function libraryTransport(
  system: KernelClient,
  appHome: string,
  account: string,
  owner: string,
  aliases: ReadonlyMap<string, string>,
  note: (line: string) => void,
  tell: (event: GatewayEvent) => void,
): Promise<SocketTransport> {
  let library: unknown;
  try {
    library = await loadSocketLibrary(system, appHome);
  } catch (error) {
    throw new NotAvailable(`${messageOf(error)}. Next: ${BRAND.command} gateway whatsapp status`);
  }
  const socket = librarySocket(library as LibraryModule, {
    folder: join(pluginFolder(appHome), "session"),
    note,
    // Only the owner is heard, in the owner's own chat.
    keepsNoteOf: ({ key }) =>
      canonicalId(key.remoteJid, aliases) === owner &&
      (key.fromMe ? account : canonicalId(key.participant ?? key.remoteJid, aliases)) === owner,
  });
  const transport = new SocketTransport({ socket, account, traits: TRAITS, aliases });
  transport.onFailure((error) =>
    tell({
      // A message that nobody can read or name, or the step after it, which the transport tries again.
      what: error instanceof GatewayError ? "message_unreadable" : "loop_failed",
      code: error instanceof Error && "code" in error ? String(error.code) : "ERR_INTERNAL",
      detail: messageOf(error),
    }),
  );
  return transport;
}

/** The models of the owner's file, read when the owner asks. Null: the file is wrong, which `models` at the computer explains. */
async function modelsOf(appHome: string) {
  try {
    const { providers, default: usual } = await readModels(appHome);
    return providers.flatMap(({ id, models }) =>
      models.map((model) => {
        const model_id = `${id}/${model.id}`;
        return { model_id, isUsual: model_id === usual };
      }),
    );
  } catch (error) {
    if (error instanceof UsageError) return null;
    throw error;
  }
}

/** Where the owner's free text runs, and the options of `run` that the owner chose for it. */
export interface WhatsappTask {
  /** The project of the gateway. The owner's file can name others for the phone (`projectsOfPhone`). */
  readonly root: string;
  readonly mode: GatewayMode;
  readonly words: readonly string[];
  readonly localOnly: boolean;
  /** The memory program of the owner, when the memory is installed; null otherwise. */
  readonly memory: MemoryProgram | null;
}

/**
 * Connects the WhatsApp channel of the owner (plan §13, H14). The mock mode talks to a played transport on this computer, and to nothing
 * else; its numbers come from `APP_WHATSAPP_OWNER` and `APP_WHATSAPP_ACCOUNT`. The owner's commands are answered by the channel; the free
 * text is a run in the project, as the API does it.
 */
export async function connectWhatsapp(
  io: Io,
  system: KernelClient,
  appHome: string,
  clock: SystemClock,
  note: (line: string) => void,
  task: WhatsappTask,
): Promise<{ channel: WhatsAppChannel; ports: readonly string[] }> {
  // The played transport needs its address; the library needs none, and its session is read where it is kept.
  const url = io.env.APP_WHATSAPP_MOCK_URL ?? "";
  if (task.mode === "mock") {
    if (url === "")
      throw new NotAvailable(
        "the mock mode needs APP_WHATSAPP_MOCK_URL: the address of the played transport",
      );
    try {
      assertZeroExternalEgress(url);
    } catch (error) {
      throw new NotAvailable(messageOf(error));
    }
  }
  const projects = () => projectsOfPhone(io.env, appHome, task.root);
  // The owner's file is read again at each start; a file that is wrong stops the start with its name.
  let rules: OwnerRules;
  try {
    rules = ownerRulesOf(appHome);
  } catch (error) {
    throw new NotAvailable(messageOf(error));
  }
  // The numbers: the owner's file first, then the environment; the account is the paired device's own number when a session is paired.
  const owner = rules.owner ?? canonicalId(io.env.APP_WHATSAPP_OWNER ?? "");
  const paired = pairedNumberAt(join(pluginFolder(appHome), "session"));
  const account = paired ?? rules.account ?? canonicalId(io.env.APP_WHATSAPP_ACCOUNT ?? "");
  if (owner === undefined || account === undefined)
    throw new NotAvailable(
      `the WhatsApp channel is on but has no numbers: write them in the owner's file, or set APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT. Next: ${BRAND.command} gateway whatsapp status`,
    );
  // The terminal has each event with its detail; the file that stays has no word and no number of a person.
  const logged = loggedNote(new PluginLog(appHome), clock);
  const tell = seldomNoted(clock, (event) => {
    logged(event);
    note(`! ${oneLine(`${event.code}: ${event.detail}`, 400)}`);
  });
  const transport: ChannelTransport =
    task.mode === "library"
      ? await libraryTransport(system, appHome, account, owner, rules.aliases, note, tell)
      : new MockTransport({ url, timeoutMs: 5_000, pollMs: 200, traits: TRAITS });
  // The speech program hears the notes; its switches and the sound of a note come from the owner and from the transport.
  const speech = speechSettingOf(io.env, appHome);
  const voice = {
    program: new VoiceProgram({ command: speech.command, env: speech.env }),
    flags: () => voiceFlagsOf(system),
    fetchSound: (mediaRef: string) =>
      transport instanceof SocketTransport
        ? transport.loadNote(mediaRef, MOST_VOICE_BYTES)
        : soundOf(url, mediaRef),
  };
  const ownerChat = `${owner}@s.whatsapp.net`;
  // Every optional port that this command connects. The report of the gateway names them, and a test compares them with the package's list.
  // Without the owner's subscription limits no destination is allowed: `/subscribe` then refuses every number.
  const ports: { -readonly [Port in OptionalPort]?: WhatsAppOptions[Port] } = {
    aliases: rules.aliases,
    // No chat is bound to a project: the only one is found without it, and among several nobody guesses.
    bindings: [],
    projects,
    review: reviewPort(system, appHome),
    screen: screenOf({ system, appHome, projects, closing: io.interrupted }),
    subscriptions: rules.subscriptions ?? { destinations: [], max_days: 1 },
    timezone: rules.timezone,
    voice,
  };
  const numbers = recordNumbers(appHome);
  ports.calls = async () =>
    (await numbers.read())?.last_calls.map(({ model_id, ended_ms, decode_tps }) => ({
      ...{ model_id, ended_ms, tokens_per_second: decode_tps },
    })) ?? null;
  ports.models = () => modelsOf(appHome);
  if (task.memory !== null) ports.memory = memoryPortOf(task.memory);
  const channel = await startWhatsapp({
    kernel: system,
    appHome,
    env: { APP_GATEWAY_MODE: task.mode },
    clock,
    url,
    transport,
    account,
    ownerChat,
    rules: {
      allowed_senders: [owner],
      groups_enabled: false,
      allowed_groups: [],
      mention: "@assistant",
      max_replies_per_minute: 30,
    },
    answer: answerWithTask(
      phoneTasks({
        io,
        system,
        projects,
        words: task.words,
        localOnly: task.localOnly,
        closing: io.interrupted,
      }),
    ),
    note: tell,
    ...ports,
  });
  return { channel, ports: Object.keys(ports) };
}
