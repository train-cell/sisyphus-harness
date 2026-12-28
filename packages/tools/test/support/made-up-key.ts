/** A private key as it stands in a file, made up. Each line of it is another one. */
export const keyOf = (kind = "", count = 12): string[] => [
  `-----${"BEGIN"} ${kind}PRIVATE KEY-----`,
  ...Array.from(
    { length: count },
    (_, at) => `${"MIIEvQ".repeat(10)}${String(at).padStart(4, "A")}`,
  ),
  `-----${"END"} ${kind}PRIVATE KEY-----`,
];
