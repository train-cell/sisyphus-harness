import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Parts(_: PageProps) {
  return <NotBuilt path="/learn/parts" inTerminal="plugins" />;
}
