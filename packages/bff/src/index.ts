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
  SiteAnswering,
  SiteDoctor,
  SiteFirstGuide,
  SiteHooks,
  SiteMemory,
  SiteMemoryNote,
  SiteModelPolicies,
  SiteModels,
  SiteModelsChange,
  SiteModelsWrite,
  SiteModelView,
  SitePolicies,
  SitePolicy,
  SiteProviderView,
  SiteProviderWrite,
  SiteSender,
  SiteSoul,
  SiteSoulChange,
  SiteToolServer,
  SiteToolServers,
  SkillChange,
} from "./ports.ts";
export { type HomeOptions, startWeb, type WebOptions, type WebServer } from "./server.ts";
export type { Grant } from "./sessions.ts";
export * from "./wire.ts";
