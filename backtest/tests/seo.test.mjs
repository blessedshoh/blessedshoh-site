// The site's canonical URLs, sitemap, robots.txt and usage events.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { robotsTxt, sitemapXml } from "@blessedshoh/kit/seo";

import { EVENTS } from "../src/lib/track.ts";

const ORIGIN = "https://backtest.blessedshoh.dev";
const PAGES = ["/", "/guide", "/methodology", "/limits"];
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the astro config names the site's own origin", () => {
  assert.match(read("../astro.config.mjs"), /site: "https:\/\/backtest\.blessedshoh\.dev"/);
});

test("the sitemap lists the four pages on the site's origin", () => {
  const xml = sitemapXml(ORIGIN, PAGES);
  for (const path of PAGES) assert.ok(xml.includes(`<loc>${ORIGIN}${path}</loc>`), path);
  assert.equal(xml.match(/<url>/g).length, 4);
});

test("the sitemap route serves exactly those pages", () => {
  const src = read("../src/pages/sitemap.xml.ts");
  assert.ok(PAGES.every((p) => src.includes(`"${p}"`)), "sitemap.xml.ts lists the four pages");
});

test("robots.txt keeps crawlers off the counting route and names the sitemap", () => {
  assert.ok(read("../src/pages/robots.txt.ts").includes('"/hit"'));
  const text = robotsTxt(ORIGIN, ["/hit"]);
  assert.match(text, /^Disallow: \/hit$/m);
  assert.match(text, new RegExp(`^Sitemap: ${ORIGIN}/sitemap.xml$`, "m"));
});

test("a page's canonical URL is built from the site origin and its own path", () => {
  const base = read("../src/layouts/Base.astro");
  assert.match(base, /new URL\(Astro\.url\.pathname, Astro\.site\)/);
});

test("the usage events are exactly the ones named for the lab", () => {
  assert.deepEqual([...EVENTS], ["run", "example", "guide_try", "shared", "link_opened", "attempts_cleared"]);
});

test("the placeholder pages exist", () => {
  for (const page of ["index", "guide", "methodology", "limits"]) assert.ok(read(`../src/pages/${page}.astro`).length > 0, page);
});
