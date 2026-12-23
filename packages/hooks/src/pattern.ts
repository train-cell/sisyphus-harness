/**
 * The tools that a hook is for: names between `|`, where `*` stands for any letters, as in `edit|write|mcp__*`. It is no
 * regular expression, so nobody has to guess what a dot means and no pattern can run for minutes.
 */
const ONE = /^[A-Za-z0-9_./*-]{1,128}$/;

export function patternProblem(pattern: string): string | null {
  const wrong = pattern.split("|").find((name) => !ONE.test(name));
  if (wrong === undefined) return null;
  return `${JSON.stringify(wrong)} is no name of a tool; write names like edit|write|mcp__*`;
}

/** Without a pattern a hook is for every tool. */
export function fitsTool(pattern: string | undefined, tool: string): boolean {
  if (pattern === undefined) return true;
  return pattern.split("|").some((name) => fits(name.split("*"), tool));
}

/** The pieces between the stars, one after the other. The first and the last stand at the ends. */
function fits(pieces: readonly string[], tool: string): boolean {
  const first = pieces[0] ?? "";
  const last = pieces.at(-1) ?? "";
  if (pieces.length === 1) return tool === first;
  if (tool.length < first.length + last.length) return false;
  if (!tool.startsWith(first) || !tool.endsWith(last)) return false;
  const end = tool.length - last.length;
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) {
    const found = tool.indexOf(piece, at);
    if (found < 0 || found + piece.length > end) return false;
    at = found + piece.length;
  }
  return true;
}
