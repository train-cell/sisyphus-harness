/** One call of the system outside the scheduler, for what another program would have done. */
import { KernelClient, type MethodName, type MethodResults } from "@harness/protocol";

export async function systemCall<M extends MethodName>(
  appHome: string,
  method: M,
  params: object,
): Promise<MethodResults[M]> {
  const client = await KernelClient.connect({ appHome, as: "system" });
  try {
    return (await client.call(method, params as never)) as MethodResults[M];
  } finally {
    client.close();
  }
}
