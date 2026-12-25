/** Public surface of @harness/bff. */

export {
  chooseHomeAddress,
  type HomeAddress,
  HomeAddressError,
  type HomeRefusal,
} from "./home-address.ts";
export { PAGE_FOLDER, type Page, PageMissing, readPage } from "./page.ts";
export type {
  Ports,
  Project,
  Site,
  SiteHooks,
  SiteMemory,
  SiteMemoryNote,
  SiteModels,
  SiteModelsChange,
  SiteModelsWrite,
  SiteModelView,
  SiteProviderView,
  SiteProviderWrite,
  SiteSoul,
  SiteSoulChange,
} from "./ports.ts";
export { type HomeOptions, startWeb, type WebOptions, type WebServer } from "./server.ts";
export type { Grant } from "./sessions.ts";
export * from "./wire.ts";
