/** The order of the calls that a script makes at the same time: reads side by side, and each change alone, as they came. */
export class Turns {
  readonly #width: number;
  readonly #waiting: { readonly change: boolean; readonly go: () => void }[] = [];
  #reading = 0;
  #changing = false;

  constructor(width: number) {
    this.#width = Math.max(1, width);
  }

  async run<T>(change: boolean, act: () => Promise<T>): Promise<T> {
    await new Promise<void>((go) => {
      this.#waiting.push({ change, go });
      this.#next();
    });
    try {
      return await act();
    } finally {
      if (change) this.#changing = false;
      else this.#reading -= 1;
      this.#next();
    }
  }

  /** Only the first one that waits may begin, so a change is not passed by the reads after it. */
  #next(): void {
    for (let first = this.#waiting[0]; first !== undefined; first = this.#waiting[0]) {
      const free = first.change ? this.#reading === 0 : this.#reading < this.#width;
      if (this.#changing || !free) return;
      this.#waiting.shift();
      if (first.change) this.#changing = true;
      else this.#reading += 1;
      first.go();
    }
  }
}
