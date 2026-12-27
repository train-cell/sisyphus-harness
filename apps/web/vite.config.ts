import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol";
import tailwindcss from "@tailwindcss/vite";
import { build, defineConfig, type Plugin } from "vite";

/** The name of the product stands in one place (plan Appendix I, O1), and the page gets it from there. */
const title = (): Plugin => ({
  name: "title",
  transformIndexHtml: (html) => html.replace("%NAME%", BRAND.name),
});

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The phone can be installed: its manifest, and its worker with the shell of the page. The name comes from the product's one place. The
 * worker's cache is named by a hash of the build, so a new build replaces the old shell.
 */
const installable = (): Plugin => ({
  name: "installable",
  async generateBundle(_options, bundle) {
    const hash = createHash("sha256");
    for (const name of Object.keys(bundle).sort()) {
      const item = bundle[name];
      if (item === undefined) continue;
      hash.update(name);
      hash.update("code" in item ? item.code : String(item.source));
    }
    const version = hash.digest("hex").slice(0, 12);
    const files = [
      "",
      "index.html",
      "manifest.webmanifest",
      "icon.svg",
      "icons/icon-192.png",
      "icons/icon-512.png",
    ];
    const shell = [...new Set([...files, ...Object.keys(bundle)])].map((name) => `./${name}`);
    const worker = await readFile(here("src/mobile/sw.js"), "utf8");
    this.emitFile({
      type: "asset",
      fileName: "sw.js",
      source: worker
        .replace("__VERSION__", () => version)
        .replace("__SHELL__", () => JSON.stringify(shell)),
    });
    const manifest = {
      name: BRAND.name,
      short_name: BRAND.name,
      start_url: "./",
      scope: "./",
      display: "standalone",
      lang: "en",
      background_color: "#0c0d10",
      theme_color: "#0c0d10",
      icons: [
        { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    };
    this.emitFile({
      type: "asset",
      fileName: "manifest.webmanifest",
      source: `${JSON.stringify(manifest, null, 2)}\n`,
    });
  },
});
const target = "es2024";

/**
 * The programs for the frame of a preview (`src/preview/frame`). They are no part of the page: the server puts them as text into the
 * document of a frame, so each of them is one file that needs no other.
 */
const frame = (): Plugin => ({
  name: "frame",
  async generateBundle() {
    const built = await build({
      configFile: false,
      root: here("."),
      logLevel: "warn",
      build: {
        target,
        write: false,
        lib: { entry: here("src/preview/frame/main.ts"), formats: ["iife"], name: "frame" },
      },
    });
    const [first] = Array.isArray(built) ? built : [built];
    if (first === undefined || !("output" in first)) throw new Error("the frame was not built");
    this.emitFile({ type: "asset", fileName: "frame/frame.js", source: first.output[0].code });
    const diagrams = await readFile(here("node_modules/mermaid/dist/mermaid.min.js"));
    this.emitFile({ type: "asset", fileName: "frame/mermaid.js", source: diagrams });
  },
});

/**
 * The phone's page (`/m`, plan Appendix C and H15): a bundle of its own, with its own HTML, its own words and no file of the Studio. It is
 * built with `vite build --mode phone` after the Studio, into the folder `dist/m`, which the Studio's build does not empty.
 */
const phone = defineConfig({
  root: here("src/mobile"),
  base: "/m/",
  plugins: [title(), installable()],
  envPrefix: "PAGE_",
  define: { __NAME__: JSON.stringify(BRAND.name) },
  build: {
    target,
    outDir: here("dist/m"),
    emptyOutDir: false,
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

const studio = defineConfig({
  root: here("."),
  plugins: [tailwindcss(), title(), frame()],
  // Nothing of the environment gets into the page.
  envPrefix: "PAGE_",
  define: { __NAME__: JSON.stringify(BRAND.name) },
  build: {
    target,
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

export default defineConfig(({ mode }) => (mode === "phone" ? phone : studio));
