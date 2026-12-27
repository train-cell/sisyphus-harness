/**
 * The model that a job is pinned to (plan H9). A job keeps the ID of a route and no name, because a name such as `provider/model` may have
 * marks that no ID has. The same route has the same ID on every computer, so it is found again in the settings of the owner.
 */
import { routeIdOf } from "@harness/router";
import type { ModelsFile } from "../models/settings.ts";

/** What the job keeps of `provider/model`. The ID of a model may have a slash too. */
export function profileOf(name: string): string {
  const slash = name.indexOf("/");
  return routeIdOf(name.slice(0, slash), name.slice(slash + 1));
}

/** `provider/model`, or null when the owner has taken this model out of the settings. Then no other one takes its place. */
export function nameOfProfile(file: ModelsFile, profile: string): string | null {
  const names = file.providers.flatMap(({ id, models }) => models.map((one) => `${id}/${one.id}`));
  return names.find((name) => profileOf(name) === profile) ?? null;
}
