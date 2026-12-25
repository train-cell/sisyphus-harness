/**
 * `gateway`: the doors for other programs on this computer (plan H9, §13): the local API in the form of the OpenAI API, and signed webhooks.
 * Each has a switch of the owner and is off until it is turned. This command serves what is on, until Ctrl-C.
 */
import { basename, join } from "node:path";
import { SystemClock } from "@harness/cron";
import {
  answerWithTask,
  assertZeroExternalEgress,
  type ChannelTransport,
  canonicalId,
  type Door,
  GATEWAY_FLAGS,
  type GatewayMode,
  gatewayModeOf,
  isOn,
  type LibraryModule,
  libraryModuleOf,
  librarySocket,
  listTokens,
  loadSocketLibrary,
  MockTransport,
  memoryPortOf,
  type OptionalPort,
  type OwnerRules,
  ownerRulesOf,
  pairedNumberAt,
  pairedSessionAt,
  pluginFolder,
  SocketTransport,
  startLocalApi,
  startWebhooks,
  startWhatsapp,
  TRAITS,
  type Trouble,
  VoiceProgram,
  WHATSAPP_FLAG,
  type WhatsAppChannel,
  type WhatsAppOptions,
} from "@harness/gateways";
import { BRAND, type KernelClient } from "@harness/protocol";
import type { MemoryProgram } from "@harness/runtime";
import { oneLine } from "@harness/tools/text";
import { numberOf, textOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { apiPorts } from "../gateway/api-ports.ts";
import { startTaker } from "../gateway/calendar.ts";
import { readHooks } from "../gateway/hooks-file.ts";
import { keepKernel } from "../gateway/keep-kernel.ts";
import { phoneTasks } from "../gateway/phone-task.ts";
import { reviewPort } from "../gateway/review.ts";
import { soundOf, speechSettingOf, voiceFlagsOf } from "../gateway/voice.ts";
import type { Io } from "../io.ts";
import { memoryProgram } from "../parts/skill.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { MODE_HELP, modeOf } from "../work/contract.ts";
import { projectAt, projectId } from "../work/project.ts";

const API_PORT = 7_421;
const HOOKS_PORT = 7_422;

export const gateway: Command = {
  name: "gateway",
  places: [],
  options: {
    project: { type: "string", short: "C" },
    port: { type: "string" },
    "hooks-port": { type: "string" },
    mode: { type: "string", short: "m" },
    "local-only": { type: "boolean" },
    ...BUDGET_OPTIONS,
  },
  summary: "let other programs on this computer give work, and take signed webhooks",
  help: `Serves what you have switched on, until Ctrl-C, and on this computer only:
  ${BRAND.command} flags set ${GATEWAY_FLAGS.api.flag_id} on        the local API, in the form of the OpenAI API. Make a token for each program: ${BRAND.command} gateway token NAME
  ${BRAND.command} flags set ${GATEWAY_FLAGS.webhooks.flag_id} on   signed webhooks. Set up each sender: ${BRAND.command} gateway hook NAME --event EVENT
A request to the API is a run like any other one, in one project. The API says yes to nothing: a run that needs your yes says so in its
answer, and you give it with ${BRAND.command} approve. A program that goes away ends its run.
  -C, --project DIR   the project in which the runs of the API work (the folder you are in)
  --port N            the port of the API (${API_PORT}). 0 takes a free one
  --hooks-port N      the port of the webhooks (${HOOKS_PORT}). 0 takes a free one
${MODE_HELP}
  --local-only        nothing of these runs leaves this computer
For each run:
${BUDGET_HELP}`,
  run: serve,
};

async function serve(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const noteLine = (line: string) => output.note(look.warn(line));
  // `mock` is the played transport, `library` the real one. Without the variable, the library is used when a session is paired here.
  const mode = gatewayModeOf(
    io.env,
    pairedSessionAt(join(pluginFolder(kernel.appHome), "session", "creds.json")),
  );
  // What is wrong in the words is said before anything listens.
  const [port, hooksPort] = [
    portIn(given, "port", API_PORT),
    portIn(given, "hooks-port", HOOKS_PORT),
  ];
  modeOf(given);
  capsOf(given);
  const system = await kernel.system();
  const { api: hasApi, webhooks: hasHooks } = await switched(system);
  const hasWhatsapp = await isOn(system, WHATSAPP_FLAG);
  if (mode === "library" && !hasWhatsapp && io.env.APP_GATEWAY_MODE === "library")
    throw new NotAvailable(
      `the library mode needs the WhatsApp channel on: ${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on`,
    );
  if (!hasApi && !hasHooks && !hasWhatsapp)
    throw new NotAvailable(
      `everything here is switched off. For WhatsApp: ${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on. For the local API: ${BRAND.command} flags set ${GATEWAY_FLAGS.api.flag_id} on. For webhooks: ${BRAND.command} flags set ${GATEWAY_FLAGS.webhooks.flag_id} on`,
    );
  const hooks = () => readHooks(kernel.appHome);
  // A file that is wrong is better noticed here than by a sender.
  const names = [...(await hooks()).keys()];
  const tell = ({ code, detail }: Trouble) =>
    output.note(look.warn(`! ${oneLine(`${code}: ${detail}`, 400)}`));
  const keeper = keepKernel(kernel, tell);
  const note = (trouble: Trouble) => {
    tell(trouble);
    keeper.look();
  };
  const clock = new SystemClock();
  const taker = hasHooks ? startTaker(system, hooks, note) : null;
  // The one client of the memory program: the skill desk and the WhatsApp channel ask it, and the first question starts it.
  const memory = hasWhatsapp ? memoryProgram(kernel.appHome) : null;
  const doors: Door[] = [];
  let whatsapp: WhatsAppChannel | null = null;
  let whatsappPorts: readonly string[] = [];
  try {
    if (hasApi) {
      const found = await projectAt(textOf(given, "project") ?? io.cwd, io.env);
      const ports = apiPorts({
        ...{ io, appHome: kernel.appHome, system, root: found.ref.root },
        words: wordsOf(given),
        localOnly: given.options["local-only"] === true,
      });
      doors.push(await startLocalApi({ kernel: system, ports, clock, note, port }));
    }
    const api = doors[0] === undefined ? null : `${doors[0].url}/v1`;
    let webhooks: string | null = null;
    if (taker !== null) {
      const arrived = () => taker.wake();
      const door = await startWebhooks({
        ...{ kernel: system, hooks, clock, note, arrived },
        port: hooksPort,
      });
      doors.push(door);
      webhooks = `${door.url}/hooks/`;
    }
    if (hasWhatsapp) {
      // The owner's free text is a run of the project that the gateway is started in, as for the API.
      const found = await projectAt(textOf(given, "project") ?? io.cwd, io.env);
      const connected = await connectWhatsapp(io, system, kernel.appHome, clock, noteLine, {
        root: found.ref.root,
        words: wordsOf(given),
        localOnly: given.options["local-only"] === true,
        memory,
        mode,
      });
      whatsapp = connected.channel;
      whatsappPorts = connected.ports;
    }
    output.result(
      {
        api,
        webhooks,
        channels: whatsapp === null ? [] : ["whatsapp"],
        whatsapp_ports: whatsappPorts,
      },
      () =>
        [
          ...(api === null ? [] : [`${look.good("✓")} the local API is at ${look.strong(api)}`]),
          ...(whatsapp === null
            ? []
            : [`${look.good("✓")} the WhatsApp channel is connected (mock mode)`]),
          ...(webhooks === null
            ? []
            : [`${look.good("✓")} webhooks are taken at ${look.strong(`${webhooks}NAME`)}`]),
        ].join("\n"),
    );
    if (api !== null && (await listTokens(system)).length === 0)
      output.note(look.warn(`no program has a token yet: ${BRAND.command} gateway token NAME`));
    if (webhooks !== null && names.length === 0)
      output.note(
        look.warn(`no sender is set up yet: ${BRAND.command} gateway hook NAME --event EVENT`),
      );
    output.note(
      look.quiet(
        whatsapp === null
          ? "no channel for messages is connected. Ctrl-C closes it"
          : "Ctrl-C closes it",
      ),
    );
    await untilStopped(io.interrupted);
  } finally {
    // The runs whose callers wait here are stopped before the connection to the kernel ends.
    await whatsapp?.close();
    await memory?.close();
    await Promise.all(doors.map((door) => door.close()));
    await taker?.stop();
    await keeper.stop();
  }
  output.note(look.quiet("· it is closed"));
  return EXIT.success;
}

async function switched(system: KernelClient) {
  const [api, webhooks] = await Promise.all([
    isOn(system, GATEWAY_FLAGS.api),
    isOn(system, GATEWAY_FLAGS.webhooks),
  ]);
  return { api, webhooks };
}

function portIn(given: Invocation["given"], name: string, usual: number): number {
  const port = numberOf(given, name) ?? usual;
  if (port > 65_535) throw new UsageError(`--${name} takes a number up to 65535`);
  return port;
}

/** What the owner has chosen for every run of the API, as options of `run`. */
const wordsOf = (given: Invocation["given"]): string[] =>
  ["mode", ...Object.keys(BUDGET_OPTIONS)].flatMap((name) => {
    const value = textOf(given, name);
    return value === undefined ? [] : [`--${name}=${value}`];
  });

const untilStopped = (interrupted: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (interrupted.aborted) done();
    interrupted.addEventListener("abort", () => done(), { once: true });
  });

/**
 * The library mode is the real transport. This build does not connect it: when the library is missing the owner is told what to install, and
 * when it is there the owner is told that the mock mode is the one that runs here. Both end with exit 6.
 */
/**
 * The library's transport: the library is loaded (only when the switch is on, and only if it is there), the socket is made over it with the
 * session of this plugin, and the channel connects it. Nothing connects here.
 */
async function libraryTransport(
  system: KernelClient,
  appHome: string,
  account: string,
  aliases: ReadonlyMap<string, string>,
  note: (line: string) => void,
  specifier: string,
): Promise<SocketTransport> {
  let library: unknown;
  try {
    library = await loadSocketLibrary(system, specifier);
  } catch (error) {
    throw new NotAvailable(`${messageOf(error)}. Next: ${BRAND.command} gateway whatsapp status`);
  }
  const socket = librarySocket(library as LibraryModule, {
    folder: join(pluginFolder(appHome), "session"),
    note,
  });
  return new SocketTransport({ socket, account, traits: TRAITS, aliases });
}

/** Where the owner's free text runs: the project of the gateway, and the options of `run` that the owner chose for it. */
interface WhatsappTask {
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
async function connectWhatsapp(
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
  const project = { project_id: projectId(task.root), root: task.root };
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
  // The speech program hears the notes; its switches and the sound of a note come from the owner and from the transport.
  const speech = speechSettingOf(io.env, appHome);
  const voice = {
    program: new VoiceProgram({ command: speech.command, env: speech.env }),
    flags: await voiceFlagsOf(system),
    fetchSound: (mediaRef: string) => soundOf(url, mediaRef),
  };
  const ownerChat = `${owner}@s.whatsapp.net`;
  // Every optional port that this command connects. The report of the gateway names them, and a test compares them with the package's list.
  // Without the owner's subscription limits no destination is allowed: `/subscribe` then refuses every number.
  const ports: { -readonly [Port in OptionalPort]?: WhatsAppOptions[Port] } = {
    aliases: rules.aliases,
    bindings: [
      { channel: "whatsapp", account, chat_id: ownerChat, project_id: project.project_id },
    ],
    projects: async () => [{ project_id: project.project_id, name: basename(task.root) }],
    review: reviewPort(system, appHome),
    subscriptions: rules.subscriptions ?? { destinations: [], max_days: 1 },
    timezone: rules.timezone,
    voice,
  };
  if (task.memory !== null) ports.memory = memoryPortOf(task.memory);
  const transport: ChannelTransport =
    task.mode === "library"
      ? await libraryTransport(
          system,
          appHome,
          account,
          rules.aliases,
          note,
          libraryModuleOf(io.env),
        )
      : new MockTransport({ url, timeoutMs: 5_000, pollMs: 200, traits: TRAITS });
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
        projects: [project],
        words: task.words,
        localOnly: task.localOnly,
        closing: io.interrupted,
      }),
    ),
    note: (event) => note(`! ${oneLine(`${event.code}: ${event.detail}`, 400)}`),
    ...ports,
  });
  return { channel, ports: Object.keys(ports) };
}
