// What search engines and link previews read, shared by every blessedshoh site: the
// sitemap, robots.txt and the schema.org JSON-LD. Pages render it through Seo.astro.

/** The person behind the sites, as named on the hub. */
export const OWNER = {
  name: "Shohruh Muhiddinov",
  url: "https://blessedshoh.dev/",
  github: "https://github.com/blessedshoh",
} as const;

type Node = Record<string, unknown>;

const escapeXml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** A sitemap of the given site-relative paths, as absolute URLs on `origin`. */
export function sitemapXml(origin: string, paths: readonly string[]): string {
  const base = origin.replace(/\/$/, "");
  const urls = paths.map((path) => {
    if (!path.startsWith("/")) throw new Error(`sitemap path ${JSON.stringify(path)} must start with /`);
    return `  <url><loc>${escapeXml(base + path)}</loc></url>`;
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    ...urls,
    `</urlset>`,
    ``,
  ].join("\n");
}

/** robots.txt: crawl everything but `disallow`, and find the sitemap on `origin`. */
export function robotsTxt(origin: string, disallow: readonly string[]): string {
  const base = origin.replace(/\/$/, "");
  return ["User-agent: *", "Allow: /", ...disallow.map((p) => `Disallow: ${p}`), "", `Sitemap: ${base}/sitemap.xml`, ""].join("\n");
}

/** The owner as a schema.org Person; blank profile links are dropped. */
export function person(sameAs: readonly (string | null | undefined)[] = [OWNER.github]): Node {
  return {
    "@type": "Person",
    name: OWNER.name,
    url: OWNER.url,
    sameAs: sameAs.filter((u): u is string => typeof u === "string" && u.length > 0),
    knowsAbout: ["Quantitative finance", "Options pricing", "Fixed income", "Python"],
  };
}

const author = (): Node => ({ "@type": "Person", name: OWNER.name, url: OWNER.url });

export function website(input: { name: string; url: string; description: string }): Node {
  return { "@type": "WebSite", ...input, inLanguage: "en", publisher: author() };
}

/** An interactive tool: free, in the browser, written by the owner. */
export function webApplication(input: { name: string; url: string; description: string }): Node {
  return {
    "@type": "WebApplication",
    ...input,
    applicationCategory: "FinanceApplication",
    operatingSystem: "Any (runs in the browser)",
    isAccessibleForFree: true,
    inLanguage: "en",
    author: author(),
  };
}

/** A methodology or limits page: technical writing that belongs to a tool. */
export function article(input: { headline: string; url: string; description: string; partOf: Node }): Node {
  const { partOf, ...rest } = input;
  return {
    "@type": "TechArticle",
    ...rest,
    inLanguage: "en",
    author: author(),
    isPartOf: { "@type": partOf["@type"], name: partOf.name, url: partOf.url },
  };
}

/**
 * The text of a JSON-LD script element: one node, or several as an @graph, with the
 * schema.org context. Every "<" is escaped, so no value can close the script element.
 */
export function jsonLdScript(nodes: Node | readonly Node[]): string {
  const body = Array.isArray(nodes)
    ? { "@context": "https://schema.org", "@graph": nodes }
    : { "@context": "https://schema.org", ...(nodes as Node) };
  return JSON.stringify(body).replace(/</g, "\\u003c");
}
