/** Voice on the phone. The recorder comes with the voice engines (plan M6.4). Until then the page says so, and does not record. */
import { useLive } from "./context.ts";

export function Voice() {
  const { words } = useLive();
  return (
    <section aria-labelledby="voice-title" className="card">
      <h2 id="voice-title">{words.voiceTitle}</h2>
      <p className="note">{words.voiceUnavailable}</p>
    </section>
  );
}
