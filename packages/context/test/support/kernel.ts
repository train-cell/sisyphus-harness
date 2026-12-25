/** Sessions in the real kernel, with everything that a compaction reads and writes there. */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { KernelClient, type MethodResults } from "@harness/protocol";
import { afterAll, beforeAll } from "vitest";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHome,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import type { CompactionPorts } from "../../src/compaction/compact.ts";
import { KernelHandoffs } from "../../src/compaction/handoffs.ts";
import { KernelSnapshots } from "../../src/compaction/snapshots.ts";
import { extractSummary } from "../../src/compaction/summary.ts";
import type { Conversation } from "../../src/conversation.ts";
import { KernelCounter } from "../../src/counting/counter.ts";
import { KernelEvidence } from "../../src/evidence/store.ts";
import type { ContextMessage } from "../../src/messages.ts";
import type { PinnedState } from "../../src/state.ts";
import { pinnedOf } from "./contract.ts";
import { conversationOf, model, work } from "./session.ts";

type Kept = MethodResults["ledger.get_turn_snapshots"];

export interface Session {
  readonly id: string;
  /** A conversation of this session. */
  talk(messages?: readonly ContextMessage[], epoch?: number): Conversation;
  /** What a compaction needs. The state of now is an input of it, and the rest is in the kernel. */
  ports(extra?: Partial<CompactionPorts>, state?: PinnedState): CompactionPorts;
  /** The handoffs of this session, oldest first, from the file of the kernel and not from what a method says about it. */
  handoffs(): number[];
  /** The context that was saved for a turn, or null. */
  turn(turnIndex: number): Promise<Kept | null>;
  /** The conversation that this turn gives back. */
  restored(turnIndex: number): Promise<Conversation | null>;
}

export interface TestKernel {
  readonly home: string;
  readonly system: KernelClient;
  readonly counter: KernelCounter;
  readonly snapshots: KernelSnapshots;
  /** The file in which the kernel keeps everything. */
  ledger<T>(work: (ledger: DatabaseSync) => T): T;
  session(): Promise<Session>;
  /** One more connection, for a second worker or for one that is lost. It is closed at the end. */
  connect(): Promise<KernelClient>;
}

/** One kernel for the tests of a file. */
export function testKernel(): TestKernel {
  let home = "";
  let kernel: RunningKernel | undefined;
  let system: KernelClient | undefined;
  const others: KernelClient[] = [];
  beforeAll(async () => {
    home = await makeHome();
    kernel = await startKernel(home);
    system = await KernelClient.connect({ appHome: home, as: "system" });
  }, 60_000);
  afterAll(async () => {
    for (const one of [system, ...others]) one?.close();
    if (kernel !== undefined) await killKernel(kernel);
    // Only its own one. Another kernel of this file can still live, and its home with it.
    await removeHome(home);
  }, 60_000);
  const client = () => {
    if (system === undefined) throw new Error("the kernel has not begun yet");
    return system;
  };
  const project = pinnedOf().project_id;
  const own: TestKernel = {
    get home() {
      return home;
    },
    get system() {
      return client();
    },
    get counter() {
      return new KernelCounter(client(), model.id);
    },
    get snapshots() {
      return new KernelSnapshots(client(), new KernelEvidence(client()));
    },
    ledger(work) {
      const ledger = new DatabaseSync(join(home, "state", "ledger.sqlite"));
      try {
        return work(ledger);
      } finally {
        ledger.close();
      }
    },
    async connect() {
      const one = await KernelClient.connect({ appHome: home, as: "system" });
      others.push(one);
      return one;
    },
    async session() {
      const { session_id: id } = await client().call("ledger.session_create", {
        ...{ surface: "tui", mode: "ask", model_profile: "replay", project_id: project },
      });
      return {
        id,
        talk: (messages = work(), epoch = 0) =>
          conversationOf([...messages], { sessionId: id, epoch }),
        ports: (extra = {}, state = pinnedOf()) => ({
          readState: async () => state,
          handoffs: new KernelHandoffs(client()),
          snapshots: own.snapshots,
          counter: own.counter,
          writer: extractSummary,
          ...extra,
        }),
        // watches: the ledger of the kernel, whose rows are read here without the kernel.
        handoffs: () =>
          own.ledger((ledger) =>
            ledger
              .prepare(
                "SELECT compaction_epoch AS epoch FROM compaction_handoffs WHERE session_id = ? ORDER BY compaction_epoch",
              )
              .all(id)
              .map(({ epoch }) => Number(epoch)),
          ),
        turn: async (turn_index) => {
          try {
            return await client().call("ledger.get_turn_snapshots", { session_id: id, turn_index });
          } catch (error) {
            if ((error as { code?: unknown }).code === "ERR_NOT_FOUND") return null;
            throw error;
          }
        },
        restored: (turnIndex) =>
          own.snapshots.restore({
            ...{ projectId: project, sessionId: id, turnIndex, model, effort: null },
          }),
      };
    },
  };
  return own;
}

/** Waits until something is so, however long the kernel takes on a busy computer. */
export async function until(isSo: () => boolean): Promise<void> {
  const last = Date.now() + 60_000;
  while (!isSo()) {
    if (Date.now() > last) throw new Error("it did not come to that");
    await new Promise((done) => setTimeout(done, 2));
  }
}
