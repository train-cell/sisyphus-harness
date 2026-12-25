/** The store of a real kernel, for the tests of a skill that was shown. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KernelClient } from "@harness/protocol";
import {
  kernelBinary,
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { manifestOf, stage } from "../../src/learning/candidate.ts";
import type { Candidate } from "../../src/record/probation.ts";

type Version = Pick<Candidate, "artifact_id" | "sha256">;

export class Store {
  home = "";
  #kernel: RunningKernel | undefined;
  #system: KernelClient | undefined;
  #owner: KernelClient | undefined;

  get system(): KernelClient {
    return there(this.#system);
  }
  get owner(): KernelClient {
    return there(this.#owner);
  }

  async open(): Promise<void> {
    this.home = await makeHome();
    await this.#start();
  }

  async #start(): Promise<void> {
    this.#kernel = await startKernel(this.home);
    this.#system = await KernelClient.connect({ appHome: this.home, as: "system" });
    this.#owner = await KernelClient.connect({ appHome: this.home, as: "owner" });
  }

  async #stop(): Promise<void> {
    this.#system?.close();
    this.#owner?.close();
    if (this.#kernel !== undefined) await killKernel(this.#kernel);
  }

  /** What the store has kept of this version. */
  textOf({ artifact_id, sha256 }: Version): string {
    const place = join(this.home, "store", "artifacts", artifact_id, "versions", sha256);
    return readFileSync(join(place, "SKILL.md"), "utf8");
  }

  /** A skill that somebody has written, as a candidate. */
  async written(artifact_id: string, text: string): Promise<Version> {
    const files = new Map([["SKILL.md", Buffer.from(text)]]);
    const skill = { artifact_id, kind: "skill", version: "1.0.0", files, live: null } as const;
    const reference = "session://s/0";
    await stage(this.system, this.home, skill, reference, new AbortController().signal);
    return { artifact_id, sha256: manifestOf(skill, reference, "ring_2a").sha256 };
  }

  /** Makes these versions live, as the promotion gate will do it. The switch is the one of the store. */
  async promoted(...versions: Version[]): Promise<void> {
    await this.#stop();
    const probe = join(dirname(kernelBinary()), "store-probe");
    for (const { artifact_id, sha256 } of versions) {
      const words = [join(this.home, "store"), "promote", artifact_id, sha256];
      const { status, stderr } = spawnSync(probe, words, { encoding: "utf8" });
      if (status !== 0) throw new Error(`${artifact_id} is not live: ${stderr}`);
    }
    await this.#start();
  }

  async close(): Promise<void> {
    await this.#stop();
    await removeHomes();
  }
}

function there<T>(it: T | undefined): T {
  if (it === undefined) throw new Error("the kernel does not run");
  return it;
}
