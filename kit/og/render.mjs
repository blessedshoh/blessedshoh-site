// Render the link-preview images from og.html and copy each into its site's public/og.png.
//
//   node kit/og/render.mjs            (from the site/ folder; all variants)
//   node kit/og/render.mjs backtest   (only the variants named)
//
// Uses a Chromium browser in headless mode: Edge on Windows by default, or the one named
// by the BROWSER environment variable. The PNGs are committed, so this only runs when the
// design changes.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const site = resolve(here, "..", "..");
const candidates = [
  process.env.BROWSER,
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const browser = candidates.find((p) => existsSync(p));
if (!browser) throw new Error(`no Chromium browser found; set BROWSER. Tried: ${candidates.join(", ")}`);

const all = { hub: "hub", options: "options", bonds: "bonds", backtest: "backtest" };
const named = process.argv.slice(2);
for (const n of named) if (!(n in all)) throw new Error(`unknown variant ${n}; known: ${Object.keys(all).join(", ")}`);
const targets = named.length ? Object.fromEntries(named.map((n) => [n, all[n]])) : all;
const out = join(here, "out");
mkdirSync(out, { recursive: true });

for (const [variant, folder] of Object.entries(targets)) {
  const png = join(out, `${variant}.png`);
  const url = `${pathToFileURL(join(here, "og.html")).href}#${variant}`;
  const result = spawnSync(
    browser,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1200,630",
      "--virtual-time-budget=4000",
      `--screenshot=${png}`,
      url,
    ],
    { stdio: "pipe", timeout: 60_000 },
  );
  if (result.status !== 0 || !existsSync(png)) {
    throw new Error(`rendering ${variant} failed: ${result.stderr?.toString() ?? result.error}`);
  }
  const target = join(site, folder, "public", "og.png");
  copyFileSync(png, target);
  console.log(`${variant}: ${Math.round(statSync(target).size / 1024)} KB -> ${folder}/public/og.png`);
}
