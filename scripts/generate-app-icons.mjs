/**
 * Generate the app icons (PWA manifest + iOS Home Screen) from one design.
 *
 *   pnpm icons:generate
 *
 * Edit BG / FG / the tiles below to restyle, then re-run and commit the output.
 * Rendered with the Chromium that Playwright already installs, so there is no
 * extra image tooling.
 *
 * Outputs:
 *   public/icons/icon.svg             the source artwork (rounded)
 *   public/icons/icon-192.png         manifest icon, purpose "any"      (rounded, transparent corners)
 *   public/icons/icon-512.png         manifest icon, purpose "any"      (rounded, transparent corners)
 *   public/icons/icon-maskable-512.png manifest icon, purpose "maskable" (full-bleed)
 *   src/app/apple-icon.png            iOS Home Screen (180x180, full-bleed: iOS applies its own mask
 *                                     and paints transparent pixels black)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { chromium } from "@playwright/test";

const BG = "#171717"; // matches the app's near-black primary
const FG = "#ffffff";

// A masonry grid of four tiles: a dashboard. Drawn in a 512 box, all inside the
// central 52% so it survives the circular crop some platforms apply to maskable icons.
const TILES = [
  [124, 124, 120, 150],
  [268, 124, 120, 90],
  [124, 298, 120, 90],
  [268, 238, 120, 150],
];

const svg = ({ size = 512, rounded }) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">
  <rect width="512" height="512" rx="${rounded ? 112 : 0}" fill="${BG}"/>
  ${TILES.map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="${FG}"/>`).join("\n  ")}
</svg>`;

const OUTPUTS = [
  { file: "public/icons/icon-192.png", size: 192, rounded: true },
  { file: "public/icons/icon-512.png", size: 512, rounded: true },
  { file: "public/icons/icon-maskable-512.png", size: 512, rounded: false },
  { file: "src/app/apple-icon.png", size: 180, rounded: false },
];

const root = path.resolve(import.meta.dirname, "..");
const browser = await chromium.launch();
try {
  for (const { file, size, rounded } of OUTPUTS) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${svg({ size, rounded })}</body></html>`,
    );
    const png = await page.locator("svg").screenshot({ omitBackground: true });
    await page.close();

    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, png);
    console.log(`  ✓ ${file} (${size}x${size}, ${rounded ? "rounded" : "full-bleed"})`);
  }

  const source = path.join(root, "public/icons/icon.svg");
  await writeFile(source, `${svg({ rounded: true })}\n`);
  console.log("  ✓ public/icons/icon.svg");
} finally {
  await browser.close();
}
