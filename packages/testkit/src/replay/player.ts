/**
 * Chooses the scripted turn for each request and records every request (plan §11.3, H4). Turns are
 * used once. The first unused turn whose `when` fits is played; otherwise the next unused one. When no
 * turn is left the player refuses: it never makes up an answer.
 */
import { TestkitError } from "../errors.ts";
import type { Cassette, Turn, When } from "./cassette.ts";
import type { NeutralMessage, ReplayRequest } from "./neutral.ts";

export interface RecordedRequest {
  requestNumber: number;
  turnIndex: number | null;
  matched: boolean;
  request: ReplayRequest;
}

export interface PlayedTurn {
  requestNumber: number;
  turn: Turn;
  matched: boolean;
}

function lastOf(messages: NeutralMessage[]): NeutralMessage | undefined {
  return messages[messages.length - 1];
}

export function fits(when: When | null, request: ReplayRequest, requestNumber: number): boolean {
  if (when === null) return true;
  if (when.turn !== null && when.turn !== requestNumber) return false;
  const last = lastOf(request.messages);
  if (when.lastRole !== null) {
    if (last === undefined || last.role !== when.lastRole) return false;
  }
  if (when.contains !== null) {
    // The system prompt counts too: what a run has learned is written there.
    const others = request.messages
      .filter((item) => item.role === "tool" || item.role === "system")
      .map((item) => item.text);
    const texts = [last?.text ?? "", ...others];
    // File names of macOS and some editors give Greek accents as a second character (NFD).
    const wanted = when.contains.normalize("NFC");
    if (!texts.some((text) => text.normalize("NFC").includes(wanted))) return false;
  }
  return true;
}

export class ReplayPlayer {
  readonly requests: RecordedRequest[] = [];
  readonly #cassette: Cassette;
  readonly #used: boolean[];

  constructor(cassette: Cassette) {
    this.#cassette = cassette;
    this.#used = cassette.turns.map(() => false);
  }

  get name(): string {
    return this.#cassette.name;
  }

  remaining(): number {
    return this.#used.filter((used) => !used).length;
  }

  next(request: ReplayRequest): PlayedTurn {
    const requestNumber = this.requests.length + 1;
    const unused = this.#cassette.turns.filter((turn) => !this.#used[turn.index]);
    const fitting = unused.find((turn) => fits(turn.when, request, requestNumber));
    const chosen = fitting ?? unused[0];
    if (chosen === undefined) {
      this.requests.push({ requestNumber, turnIndex: null, matched: false, request });
      throw new TestkitError(
        "ERR_REPLAY_EXHAUSTED",
        `cassette ${this.#cassette.name} has no turn left for request ${requestNumber}`,
      );
    }
    this.#used[chosen.index] = true;
    this.requests.push({
      requestNumber,
      turnIndex: chosen.index,
      matched: fitting !== undefined,
      request,
    });
    return { requestNumber, turn: chosen, matched: fitting !== undefined };
  }
}
