import type { PageProps } from "../../app/page-entry.ts";
import { NotBuilt } from "./not-built.tsx";

export default function Safety(_: PageProps) {
  return <NotBuilt path="/learn/safety" inTerminal="evolve" />;
}
