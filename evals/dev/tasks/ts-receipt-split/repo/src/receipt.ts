export interface Line {
  label: string;
  cents: number;
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function formatReceipt(lines: Line[]): string {
  const body = lines.map((line) => `${line.label} ${formatCents(line.cents)}`);
  const total = lines.reduce((sum, line) => sum + line.cents, 0);
  return [...body, `TOTAL ${formatCents(total)}`].join("\n") + "\n";
}
