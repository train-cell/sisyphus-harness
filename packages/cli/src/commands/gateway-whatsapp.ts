/**
 * `gateway whatsapp ACTION`: the WhatsApp channel on this computer (plan §13, H14, D49, D67). `allow-approvals` and `deny-approvals`: the owner
 * lets the WhatsApp account of the owner answer approvals and changes of the harness, and takes that back. `status` shows whether the channel is on, set up and its library
 * installed. `setup` writes the owner's number and the assistant's, and stops before the pairing of a phone, which the owner starts. `remove`
 * takes the device back and deletes the folder of the channel, and nothing else, after a question. The channel itself is switched on with
 * `flags set gateway.whatsapp on`.
 */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { withPlugin } from "../gateway/plugin.ts";

const ACTIONS = {
  "allow-approvals": "allow",
  "deny-approvals": "deny",
  status: "status",
  setup: "setup",
  remove: "remove",
  "add-project": "addProject",
  "remove-project": "removeProject",
  "allow-screenshots": "allowScreenshots",
  "deny-screenshots": "denyScreenshots",
} as const;
/** The actions about one folder. */
const OF_A_FOLDER: ReadonlySet<string> = new Set(["add-project", "remove-project"]);

export const gatewayWhatsapp: Command = {
  name: "gateway whatsapp",
  places: ["ACTION", "FOLDER?"],
  options: { wait: { type: "string" } },
  summary:
    "the WhatsApp channel: its status, its set-up, its removal, and the approvals of the owner's account",
  help: `ACTION is one of:
  allow-approvals   the WhatsApp account of the owner answers approvals, says yes or no to a change of the harness and takes one back. Until
                    then a card in WhatsApp says to answer at the computer. Whoever holds your open phone can then do the same
  deny-approvals    takes that back at once, for example when the phone is lost
  status            whether the channel is on, set up, and its library installed
  setup             what is still to do, step by step. It stops before the pairing of your phone, which you start yourself
  remove            takes the device back and deletes the folder of the channel, after a question. Nothing else is touched
  add-project       lets your phone give work in the project FOLDER (the folder you are in). It asks you, at a terminal. Until you name one,
                    the phone has the project in which the gateway works. With more than one, a message begins with the name: #name
  allow-screenshots  lets /screenshot send a picture of this program's own page to your own chat. Private parts are hidden in it, and the screen
                    of the computer is never looked at. It asks you, at a terminal. Until then no picture is taken
  deny-screenshots  takes that back at once
  remove-project    takes a project away from the phone at once. The project itself is not touched
Options (setup): --wait SECONDS   the time that the owner has to take the code, from 30 to 600 (180 by default)
Example: ${BRAND.command} gateway whatsapp allow-approvals`,
  async run(invocation) {
    const [action = "", folder] = invocation.given.places;
    if (folder !== undefined && Object.hasOwn(ACTIONS, action) && !OF_A_FOLDER.has(action))
      throw new UsageError(`${action} takes no FOLDER`);
    if (Object.hasOwn(ACTIONS, action)) {
      const actions = await withPlugin(() => import("../gateway/whatsapp-actions.ts"));
      return actions[ACTIONS[action as keyof typeof ACTIONS]](invocation);
    }
    throw new UsageError(
      `${action === "" ? "no action given" : `${action} is not an action`}. Use ${Object.keys(ACTIONS).join(" or ")}`,
    );
  },
};
