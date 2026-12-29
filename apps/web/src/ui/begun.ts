/**
 * What a person has begun on a page and not sent: words, pictures, comments, the answer that they are about. It is kept beside the fields, so
 * another tab or pane loses none of it, and so it has to go when the session ends: the next one who signs in, in the same open page, is
 * somebody else. Each store of such things says here how it is emptied, and whoever sees the end of a session calls `forgetBegun`.
 */
const stores = new Set<() => void>();

export function endsWithSession(empty: () => void): void {
  stores.add(empty);
}

export function forgetBegun(): void {
  for (const empty of stores) empty();
}
