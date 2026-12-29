/**
 * What `gateway whatsapp ACTION` does. It is loaded for these actions only, with the WhatsApp plugin, whose folder can be removed (plan §13).
 */
import { join, resolve } from "node:path";
import { isOn } from "@harness/gateways";
import {
  allowApprovals,
  denyApprovals,
  hasSessionAt,
  installCommandOf,
  libraryFolderOf,
  type OwnerRules,
  ownerFileWith,
  ownerRulesOf,
  PAIR_PROGRAM,
  PAIRING_EXIT,
  type PairingNext,
  type PairingRun,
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
} from "@harness/gateways/whatsapp";
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { askYes, Person } from "../ask.ts";
import { messageOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { inTurn } from "../in-turn.ts";
import { hasPerson, type Io } from "../io.ts";
import { writePrivate } from "../private-file.ts";
import { projectAt } from "../work/project.ts";
import { named } from "./phone-projects.ts";
import { libraryPlaceOf, whatsAppFactsOf } from "./whatsapp-facts.ts";

const MARK = { done: "✓", owner: "→", "pending-live": "·", stopped: "■" } as const;

/** The WhatsApp account of the owner answers approvals and changes of the harness from now on. */
export async function allow({ output, kernel, look }: Invocation): Promise<ExitCode> {
  const device_id = await allowApprovals(
    await kernel.owner(),
    await kernel.system(),
    kernel.appHome,
  );
  const paired = pairedSessionAt(join(pluginFolder(kernel.appHome), "session"));
  output.result({ device_id, acts_for_owner: true, paired }, () =>
    [
      look.good("✓ the WhatsApp account of the owner can now answer approvals"),
      "It can also say yes or no to a change of the harness and take one back.",
      ...(paired
        ? []
        : [
            look.warn(
              `No phone is paired yet, so nobody can answer there. First: ${BRAND.command} gateway whatsapp setup`,
            ),
          ]),
      `If the phone is lost: ${BRAND.command} gateway whatsapp deny-approvals`,
    ].join("\n"),
  );
  return EXIT.success;
}

export async function deny({ output, kernel, look }: Invocation): Promise<ExitCode> {
  await denyApprovals(await kernel.owner(), kernel.appHome);
  output.result({ acts_for_owner: false }, () =>
    look.good(
      "✓ the WhatsApp account of the owner can no longer answer approvals or decide a change of the harness",
    ),
  );
  return EXIT.success;
}

export async function status(invocation: Invocation): Promise<ExitCode> {
  const { kernel, io, output, look } = invocation;
  const { appHome } = kernel;
  const facts = await whatsAppFactsOf(await kernel.system(), appHome, io.env);
  const { on, numbers, library_version: version, paired, connected, waiting } = facts;
  const library = facts.library.replaceAll("_", " ");
  const libraryLine = {
    not_checked: "not checked, because the channel is off",
    not_safe: `not safe: ${facts.library_problem}`,
    installed: `installed${version === null ? "" : `, version ${version}`}, in ${libraryFolderOf(appHome)}`,
    not_installed: `not installed. Its place is ${libraryFolderOf(appHome)}; the owner puts it there by hand, with: ${facts.library_command}`,
  }[facts.library];
  const problem = facts.numbers_problem;
  const rules = problem === null ? rulesNow(appHome) : null;
  const lines = [
    `channel: ${on ? "on" : "off"} (${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on|off)`,
    `numbers: ${numbers ? "given (the owner's file, the paired session or APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT)" : "not given: write them in the owner's file, or set APP_WHATSAPP_OWNER and APP_WHATSAPP_ACCOUNT"}${problem === null ? "" : `; the owner's file is not right: ${problem}`}`,
    `library: ${libraryLine}`,
    `paired: ${paired ? "yes, the session folder holds a paired device" : "no: pair it with gateway whatsapp setup"}`,
    `connected: ${connected ? "yes, the gateway process that has the connection is running" : "no"}`,
    `approvals: ${facts.answers_for_owner ? "the account of the owner may answer them" : "only at the computer"}`,
    `waiting: ${waiting} message${waiting === 1 ? "" : "s"} not sent yet`,
    ...(rules === null
      ? []
      : [
          `screenshots: ${rules.allowsScreenshots ? "on, /screenshot sends a picture of this program's own page to your chat" : `off (${BRAND.command} gateway whatsapp allow-screenshots)`}`,
          ...projectLines(rules.projects),
        ]),
  ];
  const { answers_for_owner } = facts;
  output.result(
    {
      ...{ on, numbers, library, version, paired, connected, answers_for_owner, waiting },
      projects: rules?.projects ?? null,
      screenshots: rules?.allowsScreenshots ?? null,
    },
    () => lines.map((line) => look.quiet(line)).join("\n"),
  );
  return EXIT.success;
}

/**
 * The setup: the notice and the steps. Then, at a terminal and after the owner's yes, the pairing starts as a program of ours in a process of
 * its own, with the phone number that the owner types, and the time that `--wait` gives. With `--json` nothing is paired, and the result says
 * where to do it.
 */
export async function setup(invocation: Invocation): Promise<ExitCode> {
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
            sessionThere: hasSessionAt(join(pluginFolder(kernel.appHome), "session")),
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
  if (code === PAIRING_EXIT.missing || code === PAIRING_EXIT.busy) return EXIT.unavailable;
  return EXIT.failedCheck;
}

/** A file of the owner that is not right is said as what the person has to put right. */
function rulesNow(appHome: string): OwnerRules {
  try {
    return ownerRulesOf(appHome);
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

/**
 * Changes lines of the owner's file, one change after the other. The file is read again in its turn: a question can stand open for long, and what
 * another terminal has taken away meanwhile must not come back with the yes.
 */
const changeRules = (
  kernel: Invocation["kernel"],
  linesOf: (now: OwnerRules) => Parameters<typeof ownerFileWith>[1],
): Promise<void> =>
  inTurn(kernel, "gateways/whatsapp/owner.json", async () => {
    const { file, text } = ownerFileWith(kernel.appHome, linesOf(rulesNow(kernel.appHome)));
    await writePrivate(file, text);
  });

const projectsNow = (appHome: string): readonly string[] => rulesNow(appHome).projects;

const projectLines = (roots: readonly string[]): string[] =>
  roots.length === 0
    ? ["projects: the one in which the gateway works"]
    : named(roots).map(
        ({ name, root }) =>
          `project: #${oneLine(name.replace(/\s+/gu, "-"), 80)}  ${oneLine(root, 400)}`,
      );

/** More projects for the phone are more rights for whoever holds it, so a person says yes to each one. */
export async function addProject(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look, given } = invocation;
  const { root } = (await projectAt(resolve(io.cwd, given.places[1] ?? "."), io.env)).ref;
  const before = projectsNow(kernel.appHome);
  if (!before.includes(root)) {
    const withRoot = (projects: readonly string[]) => [...new Set([...projects, root])];
    // What the file does not take is said before the question.
    ownerFileWith(kernel.appHome, { projects: withRoot(before) });
    output.note(projectLines(withRoot(before)).join("\n"));
    if (!hasPerson(io))
      throw new PersonNeeded("only you can give your phone a project: do it at a terminal");
    const question = `May your phone give work in ${oneLine(root, 400)}? Whoever holds it open can then do the same.`;
    if (!(await askYes(io, question, "nothing was changed")))
      throw new PersonNeeded("nothing was changed");
    await changeRules(kernel, ({ projects }) => ({ projects: withRoot(projects) }));
  }
  return told(output, look, kernel.appHome, "the phone may give work there");
}

export async function removeProject(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look, given } = invocation;
  const typed = resolve(io.cwd, given.places[1] ?? ".");
  const before = projectsNow(kernel.appHome);
  // The folder can be gone. Then what the person has typed is the name that the list has.
  const root = before.includes(typed) ? typed : (await projectAt(typed, io.env)).ref.root;
  if (!before.includes(root))
    throw new UsageError(
      `the phone has not got ${root} by name: ${BRAND.command} gateway whatsapp status`,
    );
  await changeRules(kernel, ({ projects }) => {
    const left = projects.filter((one) => one !== root);
    return { projects: left.length === 0 ? undefined : left };
  });
  return told(output, look, kernel.appHome, "the phone has it no more");
}

/** The owner's word for `/screenshot`. The question says what is in the picture, and whether something here can draw it. */
export async function allowScreenshots({
  io,
  kernel,
  output,
  look,
}: Invocation): Promise<ExitCode> {
  const { appHome } = kernel;
  if (!rulesNow(appHome).allowsScreenshots) {
    ownerFileWith(appHome, { allow_screenshots: true });
    if (!hasPerson(io)) throw new PersonNeeded("only you can allow pictures: do it at a terminal");
    output.note(
      "/screenshot sends a picture of a page of this program to your own chat: how your tasks stand, the names of the projects of your phone,\nthe tools, and how busy the computer is. Goals, words, files and commands are hidden, and the screen of the computer is never looked at.",
    );
    const question = "Send such pictures when your phone asks for one? They go through WhatsApp.";
    if (!(await askYes(io, question, "nothing was changed")))
      throw new PersonNeeded("nothing was changed");
    await changeRules(kernel, () => ({ allow_screenshots: true }));
  }
  // The browser takes long to load, and no other action needs it.
  const { tryScreen } = await import("./screen.ts");
  const problem = await tryScreen({ appHome, closing: io.interrupted });
  output.result({ allowed: true, problem }, () =>
    [
      look.good("✓ /screenshot may send a picture of this program's own page to your chat"),
      problem === null
        ? "One was drawn now as a trial, and thrown away."
        : look.warn(`But none can be drawn yet: ${problem}`),
      `To take it back: ${BRAND.command} gateway whatsapp deny-screenshots`,
    ].join("\n"),
  );
  return EXIT.success;
}

export async function denyScreenshots({ kernel, output, look }: Invocation): Promise<ExitCode> {
  if (rulesNow(kernel.appHome).allowsScreenshots)
    await changeRules(kernel, () => ({ allow_screenshots: undefined }));
  output.result({ allowed: false }, () => look.good("✓ no picture is taken any more"));
  return EXIT.success;
}

function told(
  output: Invocation["output"],
  look: Invocation["look"],
  appHome: string,
  what: string,
): ExitCode {
  const projects = projectsNow(appHome);
  output.result({ projects }, () => [look.good(`✓ ${what}`), ...projectLines(projects)].join("\n"));
  return EXIT.success;
}

export async function remove(invocation: Invocation): Promise<ExitCode> {
  const { io, kernel, output, look } = invocation;
  if (!hasPerson(io))
    throw new PersonNeeded("only you can say this, at a terminal. Nothing was removed");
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
