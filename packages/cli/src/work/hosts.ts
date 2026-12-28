/**
 * The hosts that the person has allowed for one run. The browser and the tool `web` share them, because the question is the same: whether
 * this run may send something there. The yes ends with the run.
 */
export class RunHosts {
  readonly #hosts = new Set<string>();

  readonly isAllowed = (target: string): boolean => this.#hosts.has(target);

  readonly allow = (targets: readonly string[]): void => {
    for (const target of targets) this.#hosts.add(target);
  };
}
