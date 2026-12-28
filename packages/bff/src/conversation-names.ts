/** The names that the person gives conversations, for whatever the pages list. Without the port (`names`) there are none. */
import type { Ports } from "./ports.ts";

export const namesOf = async ({
  ports,
}: {
  readonly ports: Pick<Ports, "names">;
}): Promise<ReadonlyMap<string, string>> => (await ports.names?.read()) ?? new Map();

/** The same rows, each with the name of its conversation. */
export async function withConversation<Row extends { readonly session_id: string }>(
  server: Parameters<typeof namesOf>[0],
  rows: readonly Row[],
): Promise<(Row & { readonly conversation: string | null })[]> {
  const names = await namesOf(server);
  return rows.map((row) => ({ ...row, conversation: names.get(row.session_id) ?? null }));
}
