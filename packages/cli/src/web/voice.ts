/**
 * The ears and the voice of the page (plan H15 "Mobile", Voice): a recording goes to the voice program of this computer, and an answer is read
 * aloud by it: the same program as for the voice notes of the messenger, with the same switches of the owner and the same limit of a minute for
 * a recording. It starts with the first wish, and `close` ends it with the page. Nothing leaves this computer, and nothing is begun with what
 * was heard.
 */
import type { Site } from "@harness/bff";
import { kernelFor } from "../kernel.ts";

type Env = Readonly<Record<string, string | undefined>>;

export function voiceSiteOf(
  appHome: string,
  env: Env,
): Required<Pick<Site, "hear" | "say">> & { close(): Promise<void> } {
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
  /** The switches are read each time, so one that the owner turns off counts at once. */
  const voiceNow = async () => {
    const [{ Voice }, { voiceFlagsOf }] = await Promise.all([
      import("@harness/gateways"),
      import("../gateway/voice.ts"),
    ]);
    const flags = await withKernel(async (kernel) => voiceFlagsOf(await kernel.system()));
    return new Voice({ program: await programNow(), flags });
  };
  return {
    hear: async (sound) => {
      const heard = await (await voiceNow()).hear(sound, true);
      if (heard.kind === "write") return { kind: "write", code: heard.code };
      const { text, language, seconds } = heard;
      return { kind: "heard", text, language, seconds };
    },
    say: async (text, form) => {
      const said = await (await voiceNow()).speak(text, form);
      if (said.kind === "text") return { kind: "text", code: said.code };
      const { form: made, data } = said.sound;
      return { kind: "sound", form: made, data: Buffer.from(data).toString("base64") };
    },
    close: async () => {
      await program?.close();
    },
  };
}
