/** The lasting program as `daemon status` tells it. The page of away mode shows it, and the page of the jobs says when nothing starts them. */
import type { SiteDaemon } from "@harness/bff/wire";
import { useLayout } from "../ui/layout.ts";
import { useRead } from "./read.ts";

const LOOK_AGAIN_MS = 10_000;

export function useDaemon() {
  const language = useLayout(({ language }) => language);
  return useRead<SiteDaemon>(`/daemon?language=${language}`, { every: LOOK_AGAIN_MS });
}
