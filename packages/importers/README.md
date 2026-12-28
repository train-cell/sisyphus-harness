# @harness/importers

What other coding agents have left behind, for this harness (plan §7.7).

<!-- check: reason a fragment of the package's own code, with names that come from the package; it does not run alone -->
```ts
const { instructions, skills, commands, servers, notes } = await readProject(root, { mayRead });
const preview = await previewHome(home, appHome);      // only when the person asks for it
await copyItems(preview, ids, appHome);                // only the IDs that the person has named
```

**In a project** everything is read in place, and nothing is written or started.

| What | From |
|---|---|
| Instructions | `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, and the files that they name with `@path` (five in a row). `instructionsOnTheWay` has those of the folders above a file |
| Skills | `.agents/skills/*/SKILL.md`, `.claude/skills/*/SKILL.md`: name and description |
| Commands | `.agents/commands/**/*.md`, `.claude/commands/**/*.md`. `withArguments` puts in what the person has typed |
| MCP servers | `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json` |

These files come from whoever wrote the project. They give no right: `allowed-tools` has no effect, a line that wants to run a
command stays text, and a server starts only when the kernel allows it.

**In the home folder** (`.claude`, `.claude.json`, `.codex`, `.agents`) each item has a preview. A copy has exactly what was shown:
the ID names the content, so after a change of the file the old ID is refused. Copies go to `instructions/`, `skills/`, `commands/` and
`config/mcp.json` in the app home and belong to the person. Something else at the same place is written over only with `replaces`.
The files of the other program are never changed.

**Credentials** are never taken over. They are found by their form, by the word before them, and by the name of a variable or header.
A Markdown file goes on without them, with a note. A program that holds one, and a server with one in its command or address, is left
out as a whole. Files like `.env` are not copied.

Not read: MCP servers in `.codex/config.toml` (there is a note), settings of models, hooks and permissions of other programs.
