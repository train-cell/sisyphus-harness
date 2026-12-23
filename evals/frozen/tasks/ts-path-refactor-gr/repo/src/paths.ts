// Joins path parts with single slashes.
export function joinPath(parts: string[]): string {
  return parts
    .map((part) => part.replace(/^\/+/, "").replace(/\/+$/, ""))
    .filter((part) => part.length > 0)
    .join("/");
}
