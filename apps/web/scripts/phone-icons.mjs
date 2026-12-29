/*
 * Makes the phone's PNG icons from its SVG picture, with the Chromium of the browser tests. Run it again when the picture changes:
 * node apps/web/scripts/phone-icons.mjs
 */
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const picture = fileURLToPath(new URL("../src/mobile/public/icon.svg", import.meta.url));
const folder = fileURLToPath(new URL("../src/mobile/public/icons/", import.meta.url));
const uri = `data:image/svg+xml;base64,${(await readFile(picture)).toString("base64")}`;

await mkdir(folder, { recursive: true });
const browser = await chromium.launch();
try {
  for (const side of [192, 512]) {
    const page = await browser.newPage({
      viewport: { width: side, height: side },
      deviceScaleFactor: 1,
    });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent"><img id="picture" src="${uri}" width="${side}" height="${side}" style="display:block"></body></html>`,
    );
    await page.waitForFunction(() => document.getElementById("picture")?.complete === true);
    await page.screenshot({
      path: `${folder}icon-${side}.png`,
      omitBackground: true,
      clip: { x: 0, y: 0, width: side, height: side },
    });
    await page.close();
  }
} finally {
  await browser.close();
}
