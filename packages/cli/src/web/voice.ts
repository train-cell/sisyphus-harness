/**
 * The ears of the phone's page (plan H15 "Mobile", Voice): a recording goes to the voice program of this computer, the same one that hears the
 * voice notes of the messenger, with the same switch of the owner and the same limit of a minute. It starts with the first recording, and
 * `close` ends it with the page. Nothing leaves this computer, and nothing is begun with what was heard.
 */
import type { Site } from "@harness/bff";
import { kernelFor } from "../kernel.ts";

type Env = Readonly<Record<string, string | undefined>>;

export function voiceSiteOf(
  appHome: string,
  env: Env,
): Required<Pick<Site, "hear">> & { close(): Promise<void> } {
  const withKernel = kernelFor(env);
  let program: { close(): Promise<void> } | undefined;
  let opening: Promise<import("@harness/gateways").VoiceProgram> | undefined;
  const programNow = () => {
    opening ??= (async () => {
      const [{ VoiceProgram }, { speechSettingOf }] = await Promise.all([
        import("@harness/gateways"),
        import("../gateway/voice.ts"),
      ]);
      const { command, env: own } = speechSettingOf(env, appHome);
      const made = new VoiceProgram({ command, env: own });
      program = made;
      return made;
    })();
    // A setting that cannot be read is read again for the next recording.
    opening.catch(() => {
      opening = undefined;
    });
    return opening;
  };
  return {
    hear: async (sound) => {
      const [{ Voice }, { voiceFlagsOf }] = await Promise.all([
        import("@harness/gateways"),
        import("../gateway/voice.ts"),
      ]);
      // The switch is read for each recording, so one that the owner turns off counts at once.
      const flags = await withKernel(async (kernel) => voiceFlagsOf(await kernel.system()));
      const heard = await new Voice({ program: await programNow(), flags }).hear(sound, true);
      if (heard.kind === "write") return { kind: "write", code: heard.code };
      const { text, language, seconds } = heard;
      return { kind: "heard", text, language, seconds };
    },
    close: async () => {
      await program?.close();
    },
  };
}
