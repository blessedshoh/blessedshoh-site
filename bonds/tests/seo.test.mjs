// The shared SEO helpers in the kit: sitemaps, robots.txt and the JSON-LD every site emits.
import assert from "node:assert/strict";
import { test } from "node:test";

import { OWNER, article, jsonLdScript, person, robotsTxt, sitemapXml, webApplication, website } from "@blessedshoh/kit/seo";

const ORIGIN = "https://bonds.blessedshoh.dev";

test("the sitemap lists absolute URLs on the site's own origin", () => {
  const xml = sitemapXml(ORIGIN, ["/", "/methodology", "/limits"]);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
  for (const path of ["/", "/methodology", "/limits"]) assert.ok(xml.includes(`<loc>${ORIGIN}${path}</loc>`), path);
  assert.equal(xml.match(/<url>/g).length, 3);
});

test("the sitemap refuses a path that is not site-relative", () => {
  assert.throws(() => sitemapXml(ORIGIN, ["https://elsewhere.example/"]), /must start with \//);
});

test("robots.txt allows the site, names its sitemap and keeps crawlers off the listed paths", () => {
  const text = robotsTxt(ORIGIN, ["/hit", "/history.json"]);
  assert.match(text, /^User-agent: \*$/m);
  assert.match(text, /^Allow: \/$/m);
  assert.match(text, /^Disallow: \/hit$/m);
  assert.match(text, /^Disallow: \/history\.json$/m);
  assert.match(text, new RegExp(`^Sitemap: ${ORIGIN}/sitemap.xml$`, "m"));
});

test("the person carries the owner's name, site and profiles", () => {
  const p = person(["https://github.com/blessedshoh", "https://www.linkedin.com/in/example"]);
  assert.equal(p["@type"], "Person");
  assert.equal(p.name, OWNER.name);
  assert.equal(p.url, OWNER.url);
  assert.deepEqual(p.sameAs, ["https://github.com/blessedshoh", "https://www.linkedin.com/in/example"]);
});

test("empty profile links are left out rather than emitted as blanks", () => {
  assert.deepEqual(person(["https://github.com/blessedshoh", "", null, undefined]).sameAs, ["https://github.com/blessedshoh"]);
});

test("a web application and an article name their author and are free to use", () => {
  const app = webApplication({ name: "Fixed income lab", url: `${ORIGIN}/`, description: "Bonds." });
  assert.equal(app["@type"], "WebApplication");
  assert.equal(app.applicationCategory, "FinanceApplication");
  assert.equal(app.isAccessibleForFree, true);
  assert.equal(app.author.name, OWNER.name);
  const doc = article({ headline: "How it works", url: `${ORIGIN}/methodology`, description: "Methods.", partOf: app });
  assert.equal(doc["@type"], "TechArticle");
  assert.equal(doc.isPartOf.url, `${ORIGIN}/`);
  assert.equal(doc.author.name, OWNER.name);
});

test("a website names its owner as publisher", () => {
  const site = website({ name: "blessedshoh", url: "https://blessedshoh.dev/", description: "Quant tools." });
  assert.equal(site["@type"], "WebSite");
  assert.equal(site.publisher.name, OWNER.name);
});

test("JSON-LD is embedded with a context and cannot close its own script tag", () => {
  const out = jsonLdScript({ "@type": "Thing", name: "</script><script>alert(1)</script>" });
  const parsed = JSON.parse(out);
  assert.equal(parsed["@context"], "https://schema.org");
  assert.equal(parsed.name, "</script><script>alert(1)</script>");
  assert.ok(!out.includes("</script"), out);
  assert.ok(!out.includes("<"), out);
});

test("several JSON-LD nodes go out as one graph", () => {
  const out = JSON.parse(jsonLdScript([{ "@type": "WebSite" }, { "@type": "Person" }]));
  assert.equal(out["@context"], "https://schema.org");
  assert.deepEqual(
    out["@graph"].map((n) => n["@type"]),
    ["WebSite", "Person"],
  );
});
