import { createHash } from "node:crypto";

/** A private key as it stands in a file, made up. Each line of it is another one. */
export const keyOf = (kind = "", count = 12): string[] => [
  `-----${"BEGIN"} ${kind}PRIVATE KEY-----`,
  ...Array.from(
    { length: count },
    (_, at) => `${"MIIEvQ".repeat(10)}${String(at).padStart(4, "A")}`,
  ),
  `-----${"END"} ${kind}PRIVATE KEY-----`,
];

/** Lines as wide as those of a key, out of a hash, so that they look like the inside of a real one and are none. */
export const insideOfKey = (count: number, width = 64): string[] =>
  Array.from({ length: count }, (_, at) =>
    ["a", "b"]
      .map((part) => createHash("sha512").update(`made up ${part} ${at}`).digest("base64"))
      .join("")
      .replaceAll("=", "")
      .slice(0, width),
  );
