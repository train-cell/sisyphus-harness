/** `gateway whatsapp allow-approvals` and `gateway whatsapp deny-approvals`: the owner lets the WhatsApp account of the owner answer approvals, and takes that back (D49). */
import { allowApprovals, denyApprovals } from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";

const ACTIONS = ["allow-approvals", "deny-approvals"] as const;

export const gatewayWhatsapp: Command = {
  name: "gateway whatsapp",
  places: ["ACTION"],
  options: {},
  summary: "let the WhatsApp account of the owner answer approvals, or take that back",
  help: `ACTION is allow-approvals or deny-approvals. Until the first one is done, a card in WhatsApp says to answer at the computer.
Example: ${BRAND.command} gateway whatsapp allow-approvals`,
  async run({ given, output, kernel, look }) {
    const action = given.places[0] ?? "";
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
