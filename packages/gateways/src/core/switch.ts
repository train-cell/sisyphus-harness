/**
 * The switches of the two doors for other programs (plan §13 "flags off by default", H9). They are flags of the kernel that only the owner
 * can turn: no program of the harness lets others in. A flag without a row is off. Each request asks again, so off counts at once.
 */
import { type KernelClient, KernelError } from "@harness/protocol";

export const GATEWAY_FLAGS = {
  api: {
    flag_id: "gateway.api",
    what: "Lets other programs on this computer give the harness work, through an address in the form of the OpenAI API. Each needs a token of yours",
  },
  webhooks: {
    flag_id: "gateway.webhooks",
    what: "Lets a signed message from outside start a job of the calendar that waits for it. You name each sender with a secret",
  },
} as const;

/** The row for every model: these doors have nothing to do with a model. */
const EVERY_MODEL = "*";

export async function isOn(
  kernel: Pick<KernelClient, "call">,
  { flag_id }: { readonly flag_id: string },
): Promise<boolean> {
  try {
    const { value } = await kernel.call("flags.get", { flag_id, model_id: EVERY_MODEL });
    return value.kind === "switch" && value.value === true;
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return false;
    throw error;
  }
}
