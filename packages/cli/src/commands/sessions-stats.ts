/** `sessions stats`: runs, time, tokens, money and how they ended, in the last days, by day, by project and by model (extras §2). All of it comes from the ledger. */
import { BRAND } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { type StatsTold, statsText } from "../show/stats.ts";
import { statsOf, summaryOf } from "../work/stats.ts";

const DAY_MS = 86_400_000;
const USUAL = 30;
const MOST = 366;

export const sessionsStats: Command = {
  name: "sessions stats",
  places: [],
  options: { days: { type: "string" } },
  summary: "runs, time, tokens, money and how they ended, by day, by project and by model",
  help: `  --days N        the last N days (${USUAL} by default, at most ${MOST})
Everything comes from the ledger. What nobody reported is unknown, and is never counted as 0.
A model on this computer bills nothing, so its money is 0 for that reason. A conversation: ${BRAND.command} sessions`,
  async run({ given, output, kernel, look }) {
    const days = numberOf(given, "days") ?? USUAL;
    if (days < 1 || days > MOST) throw new UsageError(`--days takes 1 to ${MOST}`);
    const since = new Date(Date.now() - days * DAY_MS).toISOString();
    const found = kernel.hasHome ? await summaryOf(await kernel.system(), since) : statsOf([]);
    const told: StatsTold = { ...found, days, since };
    output.result(told, () => statsText(told, look));
    return EXIT.success;
  },
};
