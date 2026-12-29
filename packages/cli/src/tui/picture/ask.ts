/**
 * Asks the terminal whether it draws pictures. Its name says too little: a name can come from another terminal around this one, and an old version
 * has the same one. So each way of drawing is asked about in its own words, and only an answer counts. Every terminal answers the last question of
 * a round (which kind it is), so nobody waits for one that does not know the others.
 */
import type { Readable, Writable } from "node:stream";

export interface PictureTerminal {
  /** The graphics protocol of kitty, or the inline pictures of iTerm2. */
  readonly way: "kitty" | "iterm2";
  /** How many points one letter takes. */
  readonly cell: { readonly widthPx: number; readonly heightPx: number };
}

export interface Asked {
  readonly stdin: Readable & {
    readonly isTTY?: boolean | undefined;
    readonly isRaw?: boolean | undefined;
    setRawMode?(isRaw: boolean): unknown;
  };
  readonly stdout: Writable & { readonly isTTY?: boolean | undefined };
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** A terminal on this computer answers in a few milliseconds, and one behind a slow line in some hundred. */
const PATIENCE_MS = 500;
const ESC = "\u001b";
const KIND = `${ESC}[c`;
/** Its name and version. One that does not know this question is old, and might write the longer ones on the screen. */
const WHO = `${ESC}[>0q${KIND}`;
const KITTY = `${ESC}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ESC}\\`;
const ITERM = `${ESC}]1337;ReportCellSize\u0007`;
const CELL = `${ESC}[16t`;

const ANSWERS = {
  kind: new RegExp(`${ESC}\\[\\?[\\d;]*c`),
  who: new RegExp(`${ESC}P>\\|[^${ESC}]*${ESC}\\\\`),
  kitty: new RegExp(`${ESC}_G([^${ESC}]*)${ESC}\\\\`),
  iterm: new RegExp(
    `${ESC}\\]1337;ReportCellSize=([\\d.]+);([\\d.]+)(?:;([\\d.]+))?(?:\u0007|${ESC}\\\\)`,
  ),
  cell: new RegExp(`${ESC}\\[6;(\\d+);(\\d+)t`),
};
/** What most terminals have, for one that does not say it. */
const USUAL = { widthPx: 9, heightPx: 18 };

/** Null: it draws none, or it is not known. A multiplexer draws the letters itself and would show the picture at a wrong place, or never take it away. */
export async function askTerminal(
  { stdin, stdout, env }: Asked,
  patienceMs: number = PATIENCE_MS,
): Promise<PictureTerminal | null> {
  if (stdin.isTTY !== true || stdout.isTTY !== true || stdin.setRawMode === undefined) return null;
  if (isInside(env)) return null;
  const wasRaw = stdin.isRaw === true;
  stdin.setRawMode(true);
  const ear = new Ear(stdin);
  try {
    stdout.write(WHO);
    if (!(await ear.hears(ANSWERS.kind, patienceMs)) || ear.take(ANSWERS.who) === null) return null;
    stdout.write(`${KITTY}${ITERM}${CELL}${KIND}`);
    if (!(await ear.hears(ANSWERS.kind, patienceMs))) return null;
    const kitty = ear.take(ANSWERS.kitty);
    const iterm = ear.take(ANSWERS.iterm);
    const size = ear.take(ANSWERS.cell);
    const [, height, width, scale] = iterm ?? [];
    const cell =
      cellOf(size?.[2], size?.[1]) ??
      cellOf(Number(width) * Number(scale ?? 1), Number(height) * Number(scale ?? 1)) ??
      USUAL;
    if (/(?:^|,)i=31(?:,|;)/.test(kitty?.[1] ?? "") && kitty?.[1]?.endsWith(";OK") === true)
      return { way: "kitty", cell };
    return iterm === null ? null : { way: "iterm2", cell };
  } finally {
    ear.close();
    stdin.setRawMode(wasRaw);
  }
}

export const isInside = (env: Asked["env"]): boolean =>
  [env.TMUX, env.STY, env.ZELLIJ].some((one) => one !== undefined && one !== "") ||
  /^(?:tmux|screen|dumb)/.test(env.TERM ?? "dumb");

function cellOf(width: unknown, height: unknown): PictureTerminal["cell"] | null {
  const [widthPx, heightPx] = [Math.round(Number(width)), Math.round(Number(height))];
  const isSane = (points: number) => points >= 2 && points <= 400;
  return isSane(widthPx) && isSane(heightPx) ? { widthPx, heightPx } : null;
}

/** Hears the answers, and keeps every key that the person has pressed meanwhile for whoever listens next. */
class Ear {
  readonly #stdin: Asked["stdin"];
  /** Letter by letter as the bytes came: a key can be a part of a longer sign. */
  #heard = "";
  #wake: () => void = () => undefined;
  readonly #hear = (piece: Buffer | string) => {
    this.#heard += Buffer.from(piece as Buffer).toString("latin1");
    this.#wake();
  };

  constructor(stdin: Asked["stdin"]) {
    this.#stdin = stdin;
    stdin.on("data", this.#hear);
  }

  /** Whether the answer has come in its time. It is taken away then. */
  async hears(answer: RegExp, patienceMs: number): Promise<boolean> {
    const { promise: over, resolve: end } = Promise.withResolvers<void>();
    const timer = setTimeout(end, patienceMs);
    try {
      let isOver = false;
      void over.then(() => {
        isOver = true;
        this.#wake();
      });
      while (this.take(answer) === null) {
        if (isOver) return false;
        await new Promise<void>((done) => {
          this.#wake = done;
        });
      }
      return true;
    } finally {
      clearTimeout(timer);
    }
  }

  take(answer: RegExp): RegExpExecArray | null {
    const found = answer.exec(this.#heard);
    if (found !== null)
      this.#heard =
        this.#heard.slice(0, found.index) + this.#heard.slice(found.index + found[0].length);
    return found;
  }

  close(): void {
    this.#stdin.off("data", this.#hear);
    this.#stdin.pause();
    if (this.#heard !== "") this.#stdin.unshift(Buffer.from(this.#heard, "latin1"));
  }
}
