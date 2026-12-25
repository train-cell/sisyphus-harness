/**
 * `gateway whatsapp ACTION`: the WhatsApp channel on this computer (plan §13, H14, D49). `allow-approvals` and `deny-approvals`: the owner lets
 * the WhatsApp account of the owner answer approvals, and takes that back. `status` shows whether the channel is on, set up and its library
 * installed. `setup` writes the owner's number and the assistant's, and stops before the pairing of a phone, which the owner starts. `remove`
 * takes the device back and deletes the folder of the channel, and nothing else, after a question. The channel itself is switched on with
 * `flags set gateway.whatsapp on`.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  allowApprovals,
  denyApprovals,
  isOn,
  loadSocketLibrary,
  PAIR_PROGRAM,
  PAIRING_EXIT,
  pairingNextOf,
  pluginFolder,
  removePluginFolder,
  runPairing,
  SOCKET_LIBRARY,
  say,
  setupPlan,
  WHATSAPP_FLAG,
} from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import { askYes, Person } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson } from "../io.ts";

const ACTIONS = ["allow-approvals", "deny-approvals", "status", "setup", "remove"] as const;
const MARK = { done: "✓", owner: "→", "pending-live": "·", stopped: "■" } as const;

export const gatewayWhatsapp: Command = {
  name: "gateway whatsapp",
  places: ["ACTION"],
  options: {},
  summary:
    "the WhatsApp channel: its status, its set-up, its removal, and the approvals of the owner's account",
  help: `ACTION is one of:
  allow-approvals   the WhatsApp account of the owner answers approvals. Until then a card in WhatsApp says to answer at the computer
  deny-approvals    takes that back
  status            whether the channel is on, set up, and its library installed
  setup             what is still to do, step by step. It stops before the pairing of your phone, which you start yourself
  remove            takes the device back and deletes the folder of the channel, after a question. Nothing else is touched
Example: ${BRAND.command} gateway whatsapp allow-approvals`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const action = given.places[0] ?? "";
    if (action === "status") return status(invocation);
    if (action === "setup") return setup(invocation);
    if (action === "remove") return remove(invocation);
    if (action === "allow-approvals") {
      const device_id = await allowApprovals(
        await kernel.owner(),
        await kernel.system(),
        kernel.appHome,
      );
      output.result({ device_id, acts_for_owner: true }, () =>
        look.good("✓ the WhatsApp account of the owner can now answer approvals"),
      );
      return EXIT.success;
    }
    if (action === "deny-approvals") {
      await denyApprovals(await kernel.owner(), kernel.appHome);
      output.result({ acts_for_owner: false }, () =>
        look.good("✓ the WhatsApp account of the owner can no longer answer approvals"),
      );
      return EXIT.success;
    }
    throw new UsageError(
      `${action === "" ? "no action given" : `${action} is not an action`}. Use ${ACTIONS.join(" or ")}`,
    );
  },
};

async function status(invocation: Invocation): Promise<ExitCode> {
  const { kernel, output, look } = invocation;
  const system = await kernel.system();
  const on = await isOn(system, WHATSAPP_FLAG);
  const numbers = ["APP_WHATSAPP_OWNER", "APP_WHATSAPP_ACCOUNT"].every(
    (name) => (invocation.io.env[name] ?? "") !== "",
  );
  // The library is looked for only while the channel is on: with the channel off, "not installed" would state a fact nobody has checked.
  const library = on
    ? await loadSocketLibrary(system).then(
        () => "installed",
        () => "not installed",
      )
    : "not checked";
  const lines = [
    `channel: ${on ? "on" : "off"} (${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on|off)`,
    `numbers: ${numbers ? "given in APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT" : "not given: set APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT"}`,
    `library: ${on ? library : "not checked, because the channel is off"}`,
  ];
  output.result({ on, numbers, library }, () => lines.map((line) => look.quiet(line)).join("\n"));
  return EXIT.success;
}

/** The library is looked for, never loaded: finding it says that it can be installed, and nothing more. */
function libraryInstalled(): boolean {
  try {
    createRequire(import.meta.url).resolve(SOCKET_LIBRARY);
    return true;
  } catch {
    // intentionally ignored: a library that cannot be found is simply not installed.
    return false;
  }
}

/**
 * The setup: the notice and the steps. Then, at a terminal and after the owner's yes, the pairing starts as a program of ours in a process of
 * its own, with the phone number that the owner types. With `--json` nothing is paired, and the result says where to do it.
 */
async function setup(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look } = invocation;
  const system = await kernel.system();
  const plan = await setupPlan(system, "both");
  const command = `${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on`;
  const next = pairingNextOf(
    {
      person: hasPerson(io),
      json: output.form !== "human",
      switchOn: await isOn(system, WHATSAPP_FLAG),
      libraryThere: libraryInstalled(),
      sessionThere: existsSync(join(pluginFolder(kernel.appHome), "session", "creds.json")),
      switchCommand: command,
    },
    "both",
  );
  const lines = [
    look.quiet(plan.notice),
    ...plan.steps.map((step) => `${MARK[step.state]} ${step.text}`),
  ];
  if (next.kind === "sentence") {
    output.result({ steps: plan.steps, stoppedAt: plan.stoppedAt, pairing: next.text }, () =>
      [...lines, look.quiet(next.text)].join("\n"),
    );
    return EXIT.success;
  }
  output.result({ steps: plan.steps, stoppedAt: plan.stoppedAt, pairing: "asked" }, () =>
    lines.join("\n"),
  );
  const yes = await askYes(io, say("pair_question", "both"), say("pair_declined", "both"));
  if (!yes) {
    output.result({ pairing: "declined" }, () => look.quiet(say("pair_declined", "both")));
    return EXIT.success;
  }
  const person = new Person(io);
  let phone: string | null;
  try {
    phone = await person.line(say("pair_ask_phone", "both"));
  } finally {
    person.close();
  }
  if (phone === null || !/^\d{8,15}$/u.test(phone.trim())) {
    output.result({ pairing: "bad_phone" }, () => look.quiet(say("pair_bad_phone", "both")));
    return EXIT.invalidRequest;
  }
  const run = await runPairing({
    command: [process.execPath, PAIR_PROGRAM],
    args: [],
    parent: io.env,
    added: { APP_HOME: kernel.appHome, APP_PAIRING_PHONE: phone.trim() },
    terminal: true,
  });
  if (run.code === PAIRING_EXIT.paired) return EXIT.success;
  if (run.code === PAIRING_EXIT.interrupted) return EXIT.interrupted;
  if (run.code === PAIRING_EXIT.refused) return EXIT.denied;
  if (run.code === PAIRING_EXIT.missing) return EXIT.unavailable;
  return EXIT.failedCheck;
}

async function remove(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look } = invocation;
  const yes = await askYes(
    io,
    `Take the WhatsApp device back, and delete the folder ${pluginFolder("$APP_HOME")}? Nothing else is touched.`,
    "nothing was removed",
  );
  if (!yes) return EXIT.success;
  await denyApprovals(await kernel.owner(), kernel.appHome);
  const removed = removePluginFolder(kernel.appHome);
  output.result({ removed }, () =>
    removed
      ? `${look.good("✓")} the WhatsApp device is taken back and its folder is deleted`
      : look.quiet("there was no folder of the WhatsApp channel"),
  );
  return EXIT.success;
}
