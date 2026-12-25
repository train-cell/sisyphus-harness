/**
 * `gateway whatsapp ACTION`: the WhatsApp channel on this computer (plan §13, H14, D49). `allow-approvals` and `deny-approvals`: the owner lets
 * the WhatsApp account of the owner answer approvals, and takes that back. `status` shows whether the channel is on, set up and its library
 * installed. `setup` writes the owner's number and the assistant's, and stops before the pairing of a phone, which the owner starts. `remove`
 * takes the device back and deletes the folder of the channel, and nothing else, after a question. The channel itself is switched on with
 * `flags set gateway.whatsapp on`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  allowApprovals,
  connectionKeptAt,
  denyApprovals,
  installCommandOf,
  isOn,
  libraryEntryOf,
  libraryFolderOf,
  type OwnerRules,
  ownerRulesOf,
  PAIR_PROGRAM,
  PAIRING_EXIT,
  type PairingNext,
  type PairingRun,
  packageVersionAt,
  pairedNumberAt,
  pairedSessionAt,
  pairingNextOf,
  pluginFolder,
  removePluginFolder,
  runPairing,
  say,
  setupPlan,
  WAIT,
  WHATSAPP_FLAG,
  waitSecondsOf,
} from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import { askYes, Person } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { hasPerson, type Io } from "../io.ts";

const ACTIONS = ["allow-approvals", "deny-approvals", "status", "setup", "remove"] as const;
const MARK = { done: "✓", owner: "→", "pending-live": "·", stopped: "■" } as const;

export const gatewayWhatsapp: Command = {
  name: "gateway whatsapp",
  places: ["ACTION"],
  options: { wait: { type: "string" } },
  summary:
    "the WhatsApp channel: its status, its set-up, its removal, and the approvals of the owner's account",
  help: `ACTION is one of:
  allow-approvals   the WhatsApp account of the owner answers approvals. Until then a card in WhatsApp says to answer at the computer
  deny-approvals    takes that back
  status            whether the channel is on, set up, and its library installed
  setup             what is still to do, step by step. It stops before the pairing of your phone, which you start yourself
  remove            takes the device back and deletes the folder of the channel, after a question. Nothing else is touched
Options (setup): --wait SECONDS   the time that the owner has to take the code, from 30 to 600 (180 by default)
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
  // The numbers come from the owner's file, the paired session and the environment: the same sources as the channel reads.
  const folder = pluginFolder(kernel.appHome);
  let fromFile: OwnerRules | undefined;
  let fileProblem: string | undefined;
  try {
    fromFile = ownerRulesOf(kernel.appHome);
  } catch (error) {
    fileProblem = error instanceof Error ? error.message : "the file cannot be read";
  }
  const hasOwner =
    fromFile?.owner !== undefined || (invocation.io.env.APP_WHATSAPP_OWNER ?? "") !== "";
  const hasAccount =
    pairedNumberAt(join(folder, "session")) !== null ||
    fromFile?.account !== undefined ||
    (invocation.io.env.APP_WHATSAPP_ACCOUNT ?? "") !== "";
  const numbers = hasOwner && hasAccount;
  // The library is looked for only while the channel is on: with the channel off, "not installed" would state a fact nobody has checked.
  const place = on ? libraryPlaceOf(kernel.appHome) : null;
  const version = place?.entry ? packageVersionAt(place.entry) : null;
  const libraryLine =
    place === null
      ? "not checked, because the channel is off"
      : place.problem !== null
        ? `not safe: ${place.problem}`
        : place.entry !== null
          ? `installed${version === null ? "" : `, version ${version}`}, in ${libraryFolderOf(kernel.appHome)}`
          : `not installed. Its place is ${libraryFolderOf(kernel.appHome)}; the owner puts it there by hand, with: ${installCommandOf(kernel.appHome)}`;
  const library =
    place === null
      ? "not checked"
      : place.problem !== null
        ? "not safe"
        : place.entry !== null
          ? "installed"
          : "not installed";
  const paired = pairedSessionAt(join(folder, "session"));
  const connected = on && connectionKeptAt(join(folder, "connection.json"));
  const lines = [
    `channel: ${on ? "on" : "off"} (${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on|off)`,
    `numbers: ${numbers ? "given (the owner's file, the paired session or APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT)" : "not given: write them in the owner's file, or set APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT"}${fileProblem === undefined ? "" : `; the owner's file is not right: ${fileProblem}`}`,
    `library: ${libraryLine}`,
    `paired: ${paired ? "yes, the session folder holds a paired device" : "no: pair it with gateway whatsapp setup"}`,
    `connected: ${connected ? "yes, the gateway process that has the connection is running" : "no"}`,
  ];
  output.result({ on, numbers, library, version, paired, connected }, () =>
    lines.map((line) => look.quiet(line)).join("\n"),
  );
  return EXIT.success;
}

/**
 * The library in its one place: the file that it is loaded from, or the sentence that says why the place cannot be used. Only the place is
 * looked at here: nothing is loaded.
 */
function libraryPlaceOf(appHome: string): { entry: string | null; problem: string | null } {
  try {
    return { entry: libraryEntryOf(appHome), problem: null };
  } catch (error) {
    return {
      entry: null,
      problem: error instanceof Error ? error.message : "the place cannot be read",
    };
  }
}

/**
 * The setup: the notice and the steps. Then, at a terminal and after the owner's yes, the pairing starts as a program of ours in a process of
 * its own, with the phone number that the owner types, and the time that `--wait` gives. With `--json` nothing is paired, and the result says
 * where to do it.
 */
async function setup(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look, given } = invocation;
  const waited = given.options.wait;
  const seconds = waited === undefined ? WAIT.default : waitSecondsOf(["--wait", String(waited)]);
  if (seconds === null)
    throw new UsageError(`--wait takes a whole number of seconds, from ${WAIT.min} to ${WAIT.max}`);
  const system = await kernel.system();
  const plan = await setupPlan(system, "both");
  const command = `${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on`;
  const place = libraryPlaceOf(kernel.appHome);
  const next: PairingNext =
    place.problem !== null
      ? { kind: "sentence", text: place.problem }
      : pairingNextOf(
          {
            person: hasPerson(io),
            json: output.form !== "human",
            switchOn: await isOn(system, WHATSAPP_FLAG),
            libraryThere: place.entry !== null,
            libraryCommand: installCommandOf(kernel.appHome),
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
  // The steps are for the person at the terminal: the one result comes at the end, if a result is asked for at all.
  output.text(lines.join("\n"));
  /** The pairing program, at this terminal: with the phone's number, or with `--qr` for the code the phone scans. */
  async function pairWith(phone: string | null): Promise<PairingRun> {
    return runPairing({
      command: [process.execPath, PAIR_PROGRAM],
      args: ["--wait", String(seconds), ...(phone === null ? ["--qr"] : [])],
      parent: io.env,
      added:
        phone === null
          ? { APP_HOME: kernel.appHome }
          : { APP_HOME: kernel.appHome, APP_PAIRING_PHONE: phone },
      terminal: true,
    });
  }

  const yes = await askYes(io, say("pair_question", "both"), say("pair_declined", "both"));
  if (!yes) {
    output.result({ pairing: "declined" }, () => look.quiet(say("pair_declined", "both")));
    return EXIT.success;
  }
  // The code is scanned from this terminal, or the phone number is typed. A terminal too narrow for the code offers the number instead.
  const byCode = await askYes(io, say("pair_question_qr", "both"), say("pair_declined", "both"));
  let run: PairingRun | undefined;
  if (byCode) {
    run = await pairWith(null);
    if (run.code !== PAIRING_EXIT.narrow) return exitOf(run.code);
    const instead = await askYes(
      io,
      say("pair_narrow_offer", "both"),
      say("pair_declined", "both"),
    );
    if (!instead) return EXIT.success;
  }
  const phone = await askPhone(io);
  if (phone === null) {
    output.result({ pairing: "bad_phone" }, () => look.quiet(say("pair_bad_phone", "both")));
    return EXIT.invalidRequest;
  }
  return exitOf((await pairWith(phone)).code);
}

/** The phone number that the owner types, digits only with its country code, or null when it is not one. */
async function askPhone(io: Io): Promise<string | null> {
  const person = new Person(io);
  let phone: string | null;
  try {
    phone = await person.line(say("pair_ask_phone", "both"));
  } finally {
    person.close();
  }
  if (phone === null || !/^\d{8,15}$/u.test(phone.trim())) return null;
  return phone.trim();
}

/** The exit code of the command for the end of the pairing program. */
function exitOf(code: number | null): ExitCode {
  if (code === PAIRING_EXIT.paired) return EXIT.success;
  if (code === PAIRING_EXIT.interrupted) return EXIT.interrupted;
  if (code === PAIRING_EXIT.refused) return EXIT.denied;
  if (code === PAIRING_EXIT.missing) return EXIT.unavailable;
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
