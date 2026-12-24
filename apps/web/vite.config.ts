import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

/** The name of the product stands in one place (plan Appendix I, O1), and the page gets it from there. */
const title = (): Plugin => ({
  name: "title",
  transformIndexHtml: (html) => html.replace("%NAME%", BRAND.name),
});

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [tailwindcss(), title()],
  // Nothing of the environment gets into the page.
  envPrefix: "PAGE_",
  define: { __NAME__: JSON.stringify(BRAND.name) },
  build: {
    target: "es2024",
    // The server sends only files of its own, so nothing may stand inside another file as `data:`.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    reportCompressedSize: false,
    rolldownOptions: {
      // Packages for React say in each file where it may run. That means nothing in a page that runs only in the browser.
      onLog: (level, log, handle) => {
        if (log.code !== "MODULE_LEVEL_DIRECTIVE") handle(level, log);
      },
    },
  },
});
