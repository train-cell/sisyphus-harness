/** What the owner keeps for every project in `$APP_HOME`: the things that `import home` has copied, and what they wrote there. */
import { commandsOf } from "./commands.ts";
import { OWN } from "./home.ts";
import type { ProjectSetup } from "./project.ts";
import { serversOf } from "./servers.ts";
import { skillsOf } from "./skills.ts";
import { Source } from "./source.ts";

const [SERVERS, MEMBER] = [OWN.servers, "mcpServers"];

export async function readOwn(appHome: string): Promise<ProjectSetup> {
  const source = new Source(appHome, { mayBeMissing: true });
  const instructions = [];
  for (const file of await source.files(OWN.instructions, 0)) {
    if (!file.endsWith(".md")) continue;
    const text = await source.text(`${OWN.instructions}/${file}`);
    if (text !== null && text.text.trim() !== "") instructions.push(text);
  }
  const unread: string[] = [];
  return {
    instructions,
    skills: await skillsOf(source, [OWN.skills]),
    commands: await commandsOf(source, [OWN.commands]),
    servers: await serversOf(source, [[SERVERS, MEMBER]], {}, true, unread),
    unread,
    notes: source.notes,
  };
}
