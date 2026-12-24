/**
 * Many phrases in one pass over a stream, one letter after the other (the machine of Aho and Corasick). The time is in line
 * with the length of the text, whatever the phrases are and whatever stands in the text. A phrase is compared letter by
 * letter; there is no language of patterns, so nobody can write one that explodes.
 */

export interface Phrase {
  readonly id: number;
  readonly letters: readonly string[];
}

interface Node {
  readonly next: Map<string, number>;
  /** Where to go on when the next letter does not fit: the longest end of this text that is also a beginning. */
  fail: number;
  /** The nearest such place at which a phrase ends, or -1. */
  shorter: number;
  readonly ends: Phrase[];
}

const emptyNode = (): Node => ({ next: new Map(), fail: 0, shorter: -1, ends: [] });

export class Phrases {
  readonly #nodes: Node[] = [emptyNode()];
  /** The letters of the longest phrase. */
  readonly longest: number;

  constructor(phrases: readonly Phrase[]) {
    for (const phrase of phrases) this.#add(phrase);
    this.longest = Math.max(0, ...phrases.map(({ letters }) => letters.length));
    this.#link();
  }

  /** The place after one more letter. The first place is 0. */
  step(place: number, letter: string): number {
    for (let at = place; ; at = this.#node(at).fail) {
      const next = this.#node(at).next.get(letter);
      if (next !== undefined) return next;
      if (at === 0) return 0;
    }
  }

  /** The phrases that end at a place, longest first. */
  *endingAt(place: number): Generator<Phrase> {
    for (let at = place; at !== -1; at = this.#node(at).shorter) yield* this.#node(at).ends;
  }

  #node(at: number): Node {
    const node = this.#nodes[at];
    if (node === undefined) throw new RangeError(`there is no place ${at}`);
    return node;
  }

  #add(phrase: Phrase): void {
    let at = 0;
    for (const letter of phrase.letters) {
      const { next } = this.#node(at);
      const known = next.get(letter);
      if (known === undefined) {
        next.set(letter, this.#nodes.length);
        at = this.#nodes.length;
        this.#nodes.push(emptyNode());
      } else at = known;
    }
    if (at !== 0) this.#node(at).ends.push(phrase);
  }

  /** Shorter texts first, because the link of a text goes to a shorter one. */
  #link(): void {
    const queue = [...this.#node(0).next.values()];
    for (const at of queue) {
      const { next, fail } = this.#node(at);
      const { ends, shorter } = this.#node(fail);
      this.#node(at).shorter = ends.length > 0 ? fail : shorter;
      for (const [letter, to] of next) {
        this.#node(to).fail = this.step(fail, letter);
        queue.push(to);
      }
    }
  }
}
