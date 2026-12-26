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
} as const;

export const gatewayWhatsapp: Command = {
  name: "gateway whatsapp",
  places: ["ACTION"],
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
Options (setup): --wait SECONDS   the time that the owner has to take the code, from 30 to 600 (180 by default)
Example: ${BRAND.command} gateway whatsapp allow-approvals`,
  async run(invocation) {
    const action = invocation.given.places[0] ?? "";
    if (Object.hasOwn(ACTIONS, action)) {
      const actions = await withPlugin(() => import("../gateway/whatsapp-actions.ts"));
      return actions[ACTIONS[action as keyof typeof ACTIONS]](invocation);
    }
    throw new UsageError(
      `${action === "" ? "no action given" : `${action} is not an action`}. Use ${Object.keys(ACTIONS).join(" or ")}`,
    );
  },
};
