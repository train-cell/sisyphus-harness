export interface Rate {
  readonly name: string;
  readonly percent: number;
}

export function parseRate(text: string): Rate {
  const [name = "", percent = "0"] = text.split("=");
  return { name, percent: Number(percent) };
}
