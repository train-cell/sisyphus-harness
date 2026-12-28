/** Acts that look first and change then, one after the other, so that nobody else of this server changes anything in between. */
export class InTurn {
  #last: Promise<unknown> = Promise.resolve();

  run<T>(act: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(act);
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` gives the failure to its caller
    return mine;
  }
}
