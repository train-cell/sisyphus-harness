/**
 * `/mcp`: the MCP servers of this project and of the person, and which of them are off for the next tasks of this conversation (plan
 * M8.2). Nothing is started here. What a server offers, `/mcp again` and a switch while a task works need the servers of that task,
 * which the terminal cannot reach yet: those words say so instead of doing nothing.
 */
import { serverRowsOf } from "../commands/servers-list.ts";
import { languageOf } from "../history/language.ts";
import type { Desk } from "./desk.ts";

const WORDS = {
  en: {
    none: "No MCP server is set up. Your own are in config/mcp.json of the app folder, the project's in .mcp.json.",
    noProject: "There is no project here, so its servers are not known.",
    off: "off for the next tasks of this conversation",
    offNow: (name: string) => `${name} is off for the next tasks of this conversation`,
    onNow: (name: string) => `${name} is on again for the next tasks of this conversation`,
    unknown: (name: string) => `there is no MCP server named ${name} here`,
    usage: "/mcp lists them. /mcp off NAME and /mcp on NAME switch one for this conversation",
    notYet:
      "what a server offers, and `again`, are not in the terminal yet: they need the servers of a task that works",
    seen: "Nothing is started here. What a server offers is seen when a task works.",
  },
  el: {
    none: "Δεν έχει ρυθμιστεί κανένας διακομιστής MCP. Οι δικοί σας είναι στο config/mcp.json του φακέλου της εφαρμογής, του έργου στο .mcp.json.",
    noProject: "Δεν υπάρχει έργο εδώ, άρα οι διακομιστές του δεν είναι γνωστοί.",
    off: "εκτός για τις επόμενες εργασίες αυτής της συνομιλίας",
    offNow: (name: string) =>
      `το ${name} είναι εκτός για τις επόμενες εργασίες αυτής της συνομιλίας`,
    onNow: (name: string) =>
      `το ${name} είναι ξανά σε λειτουργία για τις επόμενες εργασίες αυτής της συνομιλίας`,
    unknown: (name: string) => `δεν υπάρχει διακομιστής MCP με το όνομα ${name} εδώ`,
    usage:
      "/mcp δείχνει όλους. /mcp off ΟΝΟΜΑ και /mcp on ΟΝΟΜΑ αλλάζουν έναν για αυτή τη συνομιλία",
    notYet:
      "το τι προσφέρει ένας διακομιστής και το `again` δεν υπάρχουν ακόμη στο τερματικό: χρειάζονται τους διακομιστές μιας εργασίας που τρέχει",
    seen: "Τίποτα δεν ξεκινά εδώ. Το τι προσφέρει ένας διακομιστής φαίνεται όταν τρέχει μια εργασία.",
  },
};

export async function mcp(desk: Desk, words: readonly string[]): Promise<void> {
  const text = WORDS[languageOf(desk.env)];
  const root = desk.facts?.project?.ref.root ?? desk.choices.folder;
  if (root === undefined) return desk.say(text.noProject);
  const rows = await serverRowsOf(root, desk.kernel.appHome);
  const [verb, name] = words;
  if (verb === undefined) {
    if (rows.length === 0) return desk.say(text.none);
    const off = new Set(desk.choices.offServers);
    for (const row of rows) {
      const where = row.kind === "program" ? "a program" : row.origin;
      const state = off.has(row.name) ? `  ${text.off}` : "";
      desk.view.note(`${row.name}  ${where}  ${row.where}${state}`);
    }
    return desk.view.note(text.seen);
  }
  if (verb === "off" || verb === "on") {
    if (name === undefined) return desk.say(text.usage);
    if (!rows.some((row) => row.name === name)) return desk.say(text.unknown(name));
    if (verb === "off") desk.choices.offServer(name);
    else desk.choices.onServer(name);
    return desk.view.note(verb === "off" ? text.offNow(name) : text.onNow(name));
  }
  if (verb === "again" || rows.some((row) => row.name === verb)) return desk.say(text.notYet);
  return desk.say(text.unknown(verb));
}
