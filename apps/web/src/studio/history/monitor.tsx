/** The monitor of this computer, the one of the app (`app/computer.tsx`). The history pages open it and build no second one. */
import { useComputer } from "../../app/computer.tsx";
import { useFrameWords } from "../../app/words.ts";
import { Button } from "../../ui/parts.tsx";

export function MonitorLink() {
  const frame = useFrameWords();
  return (
    <Button isSmall look="quiet" sign="computer" onClick={() => useComputer.getState().show(true)}>
      {frame.computer.title}
    </Button>
  );
}
