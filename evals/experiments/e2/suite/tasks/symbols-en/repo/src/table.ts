import { parseRate, type Rate } from "./rate.ts";

export class RateTable {
  readonly rates: Rate[] = [];

  add(line: string): void {
    this.rates.push(parseRate(line));
  }
}

export function readTable(text: string): RateTable {
  const table = new RateTable();
  for (const line of text.split("\n")) table.add(line);
  return table;
}
