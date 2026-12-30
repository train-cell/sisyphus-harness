/**
 * The messenger channel for the page of this computer (plan §13, Appendix C): how it stands, and the pairing that the owner begins there. The
 * plugin of the channel is loaded only when somebody asks, because its folder can be removed; then the answer is null.
 */
import type { Site, WhatsAppPairing } from "@harness/bff";
import { NotAvailable } from "../errors.ts";
import { withPlugin } from "../gateway/plugin.ts";
import { kernelFor } from "../kernel.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Pairing = import("@harness/gateways/whatsapp").PagePairing;

export function whatsAppSiteOf(
  appHome: string,
  env: Env,
): Required<Pick<Site, "whatsApp" | "pairWhatsApp" | "stopPairing">> & { close(): Promise<void> } {
  const withKernel = kernelFor(env);
  let pairing: Pairing | null = null;
  const stop = async (): Promise<WhatsAppPairing | null> => (await pairing?.stop()) ?? null;
  return {
    whatsApp: () =>
      orNoPlugin(async () => {
        const { deviceWithoutPhone, whatsAppFactsOf } = await import(
          "../gateway/whatsapp-facts.ts"
        );
        const facts = await withKernel(async (kernel) =>
          whatsAppFactsOf(await kernel.system(), appHome, env),
        );
        const { library_problem: _problem, ...status } = facts;
        const device_without_phone = deviceWithoutPhone(appHome);
        return { ...status, device_without_phone, pairing: pairing?.shown ?? null };
      }),
    pairWhatsApp: () =>
      orNoPlugin(async () => {
        const { mayPairOnPage } = await import("../gateway/whatsapp-facts.ts");
        const { PagePairing } = await import("@harness/gateways/whatsapp");
        const isUnderWay = pairing?.shown?.state === "waiting";
        const why = isUnderWay
          ? null
          : await withKernel(async (kernel) => mayPairOnPage(await kernel.system(), appHome));
        if (why !== null) return why;
        pairing ??= new PagePairing({ appHome, env });
        return pairing.begin();
      }),
    stopPairing: stop,
    // A page that closes leaves no program behind that waits for a phone.
    close: async () => {
      await stop();
    },
  };
}

async function orNoPlugin<T>(ask: () => Promise<T>): Promise<T | null> {
  try {
    return await withPlugin(ask);
  } catch (error) {
    if (error instanceof NotAvailable) return null;
    throw error;
  }
}
