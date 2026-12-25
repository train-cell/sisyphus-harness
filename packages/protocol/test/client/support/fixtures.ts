/** A home with token files and a fake kernel in it, for tests that need a scripted socket. */
import { type Custom, type FakeKernel, type Script, startFakeKernel } from "./fake-kernel.ts";
import { makeHome } from "./real-kernel.ts";
import { prepareTokens } from "./shared-cases.ts";

export interface FakeHome {
  readonly home: string;
  readonly fake: FakeKernel;
}

/** stands in: a kernel that breaks its own protocol, as `startFakeKernel` says. */
export async function fakeHome(script: Script = "plain", custom?: Custom): Promise<FakeHome> {
  const home = await makeHome();
  await prepareTokens(home);
  const fake = await startFakeKernel(home, script, custom);
  return { home, fake };
}
