/**
 * `gateway`: the doors for other programs on this computer (plan H9, §13): the local API in the form of the OpenAI API, and signed webhooks.
 * Each has a switch of the owner and is off until it is turned. This command serves what is on, until Ctrl-C.
 */
import type { Readable } from "node:stream";
import { SystemClock } from "@harness/cron";
import {
  type Door,
  GATEWAY_FLAGS,
  gatewayModeOf,
  isOn,
  listTokens,
  startLocalApi,
  startWebhooks,
  type Trouble,
} from "@harness/gateways";
import type { WhatsAppChannel } from "@harness/gateways/whatsapp";
import { BRAND, type KernelClient } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { apiPorts } from "../gateway/api-ports.ts";
import { startTaker } from "../gateway/calendar.ts";
import { readHooks } from "../gateway/hooks-file.ts";
import { keepKernel } from "../gateway/keep-kernel.ts";
import { withPlugin } from "../gateway/plugin.ts";
import { memoryProgram } from "../parts/skill.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { MODE_HELP, modeOf } from "../work/contract.ts";
import { WHATSAPP } from "../work/flags.ts";
import { projectAt } from "../work/project.ts";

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
    // The lasting program starts this command with a pipe for its input: when the pipe closes, the program that started it is gone.
    "stop-when-stdin-closes": { type: "boolean" },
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
  // What is wrong in the words is said before anything listens.
  const [port, hooksPort] = [
    portIn(given, "port", API_PORT),
    portIn(given, "hooks-port", HOOKS_PORT),
  ];
  modeOf(given);
  capsOf(given);
  const system = await kernel.system();
  const { api: hasApi, webhooks: hasHooks } = await switched(system);
  const hasWhatsapp = await isOn(system, WHATSAPP);
  const plugin = hasWhatsapp ? await withPlugin(() => import("../gateway/whatsapp.ts")) : null;
  // `mock` is the played transport, `library` the real one. Without the variable, the library is used when a session is paired here.
  const mode = gatewayModeOf(io.env, plugin?.isPairedAt(kernel.appHome) ?? false);
  if (mode === "library" && !hasWhatsapp && io.env.APP_GATEWAY_MODE === "library")
    throw new NotAvailable(
      `the library mode needs the WhatsApp channel on: ${BRAND.command} flags set ${WHATSAPP.flag_id} on`,
    );
  if (!hasApi && !hasHooks && !hasWhatsapp)
    throw new NotAvailable(
      `everything here is switched off. For WhatsApp: ${BRAND.command} flags set ${WHATSAPP.flag_id} on. For the local API: ${BRAND.command} flags set ${GATEWAY_FLAGS.api.flag_id} on. For webhooks: ${BRAND.command} flags set ${GATEWAY_FLAGS.webhooks.flag_id} on`,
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
    if (plugin !== null) {
      // The owner's free text is a run of the project that the gateway is started in, as for the API.
      const found = await projectAt(textOf(given, "project") ?? io.cwd, io.env);
      const connected = await plugin.connectWhatsapp(io, system, kernel.appHome, clock, noteLine, {
        root: found.ref.root,
        words: wordsOf(given),
        localOnly: given.options["local-only"] === true,
        memory,
        mode,
      });
      whatsapp = connected.channel;
      whatsappPorts = connected.ports;
      const channel = connected.channel;
      // Only the lasting program looks for a sleep. It asks here, so that the jobs that it has missed wait until their channel is back.
      io.parent?.onWake(async (sleptMs) => (await channel.wake(sleptMs)).reconnected.connected);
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
            : [
                `${look.good("✓")} the WhatsApp channel is connected${mode === "mock" ? " (mock mode: a played transport)" : ""}`,
              ]),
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
    await untilStopped(
      io.interrupted,
      given.options["stop-when-stdin-closes"] === true ? io.stdin : null,
    );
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

/** Until Ctrl-C, or, when asked, until the input closes: a program that started this one with a pipe for its input has gone. */
const untilStopped = (interrupted: AbortSignal, input: Readable | null): Promise<void> =>
  new Promise((done) => {
    if (interrupted.aborted) done();
    interrupted.addEventListener("abort", () => done(), { once: true });
    if (input !== null) {
      input.once("end", () => done());
      input.once("close", () => done());
      input.resume();
    }
  });
