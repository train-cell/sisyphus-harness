/**
 * The decisions of the backends, which live in their organ folders (`organ/<name>/entry.mjs`). The kit judges the same file that
 * runs here, so a refusal of the kit is a refusal of the harness. The file is loaded as it is, with no copy.
 */

/** What the Docker decision answers for one allowed request. */
export interface ContainerCommand {
  /** The argv of `docker run`, first word included. */
  readonly argv: readonly string[];
  /** The argv that removes the container by its name, for the end of the run. */
  readonly teardown: readonly string[];
  readonly timeout_ms: number;
}

export interface DockerDecision {
  run(input: unknown): Promise<ContainerCommand>;
}

/** The Docker decision, loaded from its folder. The import has no type of its own, so the shape is given here. */
export async function dockerDecision(): Promise<DockerDecision> {
  const url = new URL("../organ/docker/entry.mjs", import.meta.url);
  return (await import(url.href)) as DockerDecision;
}

export interface SshDecision {
  run(input: unknown): Promise<{ readonly argv: readonly string[]; readonly timeout_ms: number }>;
}

/** The SSH decision, loaded from its folder. The shape is given here, as for the Docker decision. */
export async function sshDecision(): Promise<SshDecision> {
  const url = new URL("../organ/ssh/entry.mjs", import.meta.url);
  return (await import(url.href)) as SshDecision;
}
