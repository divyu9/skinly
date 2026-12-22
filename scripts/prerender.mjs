#!/usr/bin/env node
/**
 * Writes a real HTML file for every page we want indexed.
 *
 * The site is a single-page app served from Hostinger, and until now every URL
 * answered with the same `index.html`: one title, one description, and a
 * canonical pointing at the homepage. Crawlers that do not run JavaScript
 * (WhatsApp, Facebook, most AI crawlers) saw only that, and Google saw two
 * canonicals on every product page and picked whichever it liked.
 *
 * After `vite build` this script reads the live catalogue from Firestore (the
 * collections involved are world-readable, as the storefront itself relies
 * on) and writes, for each indexable route:
 *
 *   dist/products/<slug>.html   dist/<seo-slug>.html   dist/devices.html ...
 *
 * each with its own title, description, canonical, Open Graph tags and JSON-LD
 * in <head>, plus a <noscript> summary for crawlers that never run the app.
 * The tags carry `data-rh="true"`, the attribute react-helmet-async owns, so
 * when the app boots Helmet replaces them instead of adding a second set.
 *
 * It also writes the sitemaps and the routing half of `.htaccess`. It never
 * fails the build: if Firestore cannot be reached, the static routes and the
 * app shell are still written and `.htaccess` keeps the old catch-all
 * behaviour, so the site degrades to exactly what it was before.
 */

import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { offerShippingAndReturns, productMaterial } from "../src/lib/merchant-schema.mjs";
import { resolveSeoTarget, selectSeoProducts, seoCopy, brandGadgetLabel, gadgetLabel, oneRowPerDesign, slugify, productSeoTitle } from "../src/lib/seo-pages.mjs";
import { GUIDES } from "../src/content/guides.mjs";
import { GUIDES_META, GUIDE_CLUSTERS, guideBodyHtml, guideJsonLd, guideLinks, guideIssues, imageOf } from "../src/lib/guides.mjs";
import { CATEGORY_PAGES, GADGET_PAGES, homeMeta, PRODUCTS_META, CATALOGUE_CLAIMS, ORGANIZATION_LD, HOME_FAQS, HOME_FAQ_LD } from "../src/lib/category-paths.mjs";

const SITE = "https://goskinly.com";
const DIST = path.resolve("dist");
const OG_DEFAULT = `${SITE}/og-default.jpg`;
const FALLBACK_PROJECT = "skinly-3003b"; // not a secret: it ships in the client bundle

/** Legacy or junk SEO slugs that .htaccess redirects; never prerender them. */
const REDIRECTED_SLUGS = new Set([
  "samsung-azx1-skins",
  "samsung-skins-skins",
  "samsung-galaxy-s23-skins-1",
  "samsung-galaxy-s24-skins-1",
  "mac-mini-skins-1",
  "one-plus-nord-ce-5-skins",
  "master-skins",
  // Slugs that stuttered; .htaccess sends each to the page it duplicated.
  "lens-skins-skins",
  "lens-skins-lens-skins",
  "charger-skins-skins",
  "camera-skins-skins",
  "camera-skins-camera-skins",
  "laptop-skins-skins",
  "laptop-skins-laptop-skins",
  "matte-phone-skins-phone-skins",
  "3d-embossed-phone-skins-phone-skins",
]);

/** First path segments the app owns; an SEO page may not shadow them. */
const RESERVED = new Set([
  "", "account", "auth", "backend-skinly", "admin", "cart", "checkout", "orders",
  "payment", "mock-payment", "products", "devices", "policies", "magneto-x",
  "assets", "magneto", "app", "404", "index", "sitemap", "robots", "seo-data",
  "skins", "cases-covers", "camera-rings", "screen-protectors", "accessories", "guides",
]);

const CATEGORY_FALLBACK = {
  skin: "Skins",
  "case-cover": "Cases & Covers",
  "camera-ring": "Camera Rings",
  "magneto-x": "Magneto X",
  glass: "Screen Protectors",
  accessory: "Accessories",
};

// ─── helpers ──────────────────────────────────────────────────────────────────

const log = (...a) => console.log("[prerender]", ...a);

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * Plain text from a description, which may be HTML or the markdown the
 * generator writes ("**Transform your iPhone**…"). Every caller wants text —
 * meta descriptions, JSON-LD, the Merchant feed — and the markdown markers
 * were going out literally: Merchant Center showed "*Launch into…".
 */
const stripHtml = (s) =>
  String(s ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")      // [text](url) -> text
    .replace(/(\*\*|__)(.+?)\1/g, "$2")                 // **bold** / __bold__
    .replace(/(^|[\s(])[*_]([^*_\n]+?)[*_](?=[\s).,!?:;]|$)/gm, "$1$2") // *italic*
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+•]\s+|>\s+)/gm, "") // headings, bullets, quotes
    .replace(/[*`]{1,3}/g, "")                           // any marker left over
    .replace(/\s+/g, " ")
    .trim();

const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");

/**
 * The generated copy, kept as markup instead of flattened to a paragraph.
 *
 * Every page's prompt asks the model for three internal links inside the
 * prose, and it writes them — then `stripHtml` turned them into text and
 * `esc` made sure they could never be anything else. Eight hundred links
 * across the landing pages, written and thrown away on every build.
 *
 * They are worth keeping, and the copy reads better with its own headings and
 * lists. But this is model output that an admin can also edit by hand, so
 * nothing is trusted: a small list of tags survives, every attribute is
 * dropped except an href, and an href has to point somewhere on this site.
 * That rules out javascript:, data:, on* handlers and style in one go, by
 * allowing rather than forbidding.
 */
const ALLOWED_TAGS = new Set(["p", "h2", "h3", "h4", "ul", "ol", "li", "strong", "em", "b", "i", "br"]);

const safeHref = (raw) => {
  const href = String(raw || "").trim();
  if (href.startsWith("/") && !href.startsWith("//")) return `${SITE}${href}`;
  if (href.startsWith(`${SITE}/`) || href === SITE) return href;
  // Anything else — another origin, a scheme, a protocol-relative URL — is
  // not what this content is for.
  return null;
};

function safeHtml(raw, knownPaths) {
  const withoutScripts = String(raw ?? "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  // Links opened but not kept: their closing tag has to go with them, or the
  // markup ends up with a stray </a> hanging after the words.
  let openLinks = 0;
  let deadLinks = 0;
  const out = withoutScripts.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (whole, tagRaw, attrs) => {
    const tag = tagRaw.toLowerCase();
    const closing = whole.startsWith("</");
    if (tag === "a") {
      if (closing) {
        if (openLinks === 0) return "";
        openLinks--;
        return "</a>";
      }
      const href = safeHref((attrs.match(/\shref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i) || [])
        .slice(2).find((x) => x !== undefined));
      /*
       * A link that cannot be trusted keeps its words and loses its link —
       * and so does one that points at a page which does not exist.
       *
       * The generator's prompt shows an example anchor, and the model copies
       * it: Poco's page came back linking to /poco-galaxy-s25-ultra-skins.
       * It will always be able to invent a slug, so the build checks each one
       * against the pages it is actually writing. A dead internal link is
       * worse than no link.
       */
      if (!href) return "";
      if (knownPaths && !knownPaths.has(href.replace(SITE, "") || "/")) {
        deadLinks++;
        return "";
      }
      openLinks++;
      return `<a href="${esc(href)}">`;
    }
    if (!ALLOWED_TAGS.has(tag)) return " ";
    return closing ? `</${tag}>` : `<${tag}>`;
  });
  if (deadLinks) safeHtml.dead = (safeHtml.dead || 0) + deadLinks;
  // Tidy what the removals left behind.
  return out.replace(/\s+/g, " ").replace(/> </g, "><").trim();
}

/** Cuts long markup at the end of a block, never in the middle of a tag. */
function clipHtml(html, n) {
  if (html.length <= n) return html;
  const cut = html.slice(0, n);
  const end = Math.max(
    cut.lastIndexOf("</p>"), cut.lastIndexOf("</li>"), cut.lastIndexOf("</ul>"),
    cut.lastIndexOf("</ol>"), cut.lastIndexOf("</h2>"), cut.lastIndexOf("</h3>"),
  );
  return end > 0 ? cut.slice(0, end + cut.slice(end).indexOf(">") + 1) : stripHtml(cut);
}

const titleCase = (slug) =>
  String(slug)
    .split("-")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");

/** Cloudinary's account is gone; its URLs answer 401. */
const liveImage = (u) => typeof u === "string" && /^https?:\/\//.test(u) && !u.includes("res.cloudinary.com");
/*
 * The same R2 object on the shop's own image domain. Stored URLs point at the
 * bucket's pub-….r2.dev address, which Cloudflare rate-limits and says is not
 * for production; Google fetching every product picture for Shopping hit it
 * ("Image not processed", "Unable to show image"). What crawlers are handed —
 * the feed, Product schema, og:image, the image sitemap — uses cdn.goskinly.com.
 */
const publicImage = (u) => String(u || "").replace(/^https:\/\/pub-[a-z0-9]+\.r2\.dev\//i, "https://cdn.goskinly.com/");

// JSON inside <script> must not be able to close the tag.
const jsonLd = (obj) =>
  `<script type="application/ld+json" data-rh="true">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

async function projectId() {
  if (process.env.VITE_FIREBASE_PROJECT_ID) return process.env.VITE_FIREBASE_PROJECT_ID;
  for (const f of [".env.production.local", ".env.local", ".env.production", ".env"]) {
    try {
      const m = (await fs.readFile(f, "utf8")).match(/^VITE_FIREBASE_PROJECT_ID=(.+)$/m);
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    } catch {
      /* not there */
    }
  }
  return FALLBACK_PROJECT;
}

const unwrap = (v) => {
  if (!v || typeof v !== "object") return v;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return Date.parse(v.timestampValue);
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(unwrap);
  if ("mapValue" in v)
    return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, unwrap(x)]));
  return v;
};

async function getJson(url, init = {}) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw last;
}

async function readCollection(project, name) {
  const base = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/${name}`;
  const out = [];
  let token = "";
  do {
    const body = await getJson(`${base}?pageSize=300${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
    for (const d of body.documents || []) {
      out.push({ _id: d.name.split("/").pop(), ...unwrap({ mapValue: { fields: d.fields || {} } }) });
    }
    token = body.nextPageToken || "";
  } while (token);
  return out;
}

/**
 * Approved reviews only — the one way the rules let the public read them
 * (firestore.rules: status == "approved"). An unfiltered list was refused,
 * the refusal was caught as "no reviews", and every build since shipped
 * product pages without their rating and /reviews without a single review.
 */
async function readApprovedReviews(project) {
  const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`;
  const rows = await getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "reviews" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "approved" } } },
      limit: 2000,
    } }),
  });
  return (Array.isArray(rows) ? rows : []).filter((r) => r.document)
    .map((r) => ({ _id: r.document.name.split("/").pop(), ...unwrap({ mapValue: { fields: r.document.fields || {} } }) }));
}

/**
 * The guides the writer published (functions/src/guidesAuto.ts). Each is
 * stored whole as JSON in `guide` (tables are arrays of arrays, which
 * Firestore can't hold as fields). Only published ones are readable
 * (firestore.rules), so the query asks for exactly those.
 */
async function readPublishedGuides(project) {
  const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`;
  const rows = await getJson(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "guides" }],
      where: { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "published" } } },
      limit: 1000,
    } }),
  });
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r.document) continue;
    const d = unwrap({ mapValue: { fields: r.document.fields || {} } });
    try {
      const g = JSON.parse(String(d.guide || ""));
      if (g?.slug && Array.isArray(g.sections)) out.push({ ...g, auto: true });
    } catch { /* a row that doesn't parse is skipped, not shipped */ }
  }
  return out;
}

/*
 * Every model's mockup files from mockupCoverage (functions/src/mockupCoverage.ts):
 * ~1,500 documents, one per phone, each mapping a design's sku to its R2 key.
 * Querying the 184k mockups model by model cost ~600k Firestore reads a build,
 * half the bill (Nov 2026). Keyed "brand|model", as the mockups are filed; a
 * model missing here (or written before `files` existed) falls back to the query.
 */
let coverageFiles = null; // a promise, so pages built in parallel share one read
async function loadCoverageFiles(project) {
  const map = new Map();
  for (const d of await readCollection(project, "mockupCoverage")) {
    if (!d.files || typeof d.files !== "object") continue;
    const key = `${d.brand}|${d.model}`;
    map.set(key, { ...(map.get(key) || {}), ...d.files });
  }
  return map;
}
async function mockupRowsFor(project, brand, model) {
  coverageFiles ||= loadCoverageFiles(project).catch((e) => { log(`mockupCoverage not read (${e?.message || e}); querying mockups`); return new Map(); });
  const files = (await coverageFiles).get(`${brand}|${model}`);
  if (files) return Object.entries(files).map(([sku, r2Key]) => ({ sku, r2Key }));
  return readMockups(project, brand, model);
}

/** Every mockup row for one device (the storefront asks the same question). */
async function readMockups(project, brand, model) {
  const url = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents:runQuery`;
  const eq = (field, value) => ({ fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: { stringValue: value } } });
  const body = JSON.stringify({
    structuredQuery: {
      from: [{ collectionId: "mockups" }],
      where: { compositeFilter: { op: "AND", filters: [eq("brand", brand), eq("model", model)] } },
    },
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`${res.status}`);
      const rows = await res.json();
      return rows.filter((r) => r.document).map((r) => unwrap({ mapValue: { fields: r.document.fields || {} } }));
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  return [];
}

const R2 = "https://pub-db30b224c5eb4a378f7b3fd8fd5f2272.r2.dev";
const mockupUrl = (m) => (m?.r2Key ? `${R2}/${m.r2Key.split("/").map(encodeURIComponent).join("/")}` : null);
// SKUs differ by suffix between catalogues, e.g. R-01 vs R-01-PH (as in firebase-hooks).
const skuMatches = (a, b) => {
  a = String(a || "").toUpperCase();
  b = String(b || "").toUpperCase();
  return !!a && !!b && (a === b || a.startsWith(b + "-") || b.startsWith(a + "-"));
};

/** Run async jobs a few at a time. */
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k], k);
      }
    }),
  );
  return out;
}

// ─── the <head> for one page ──────────────────────────────────────────────────

function headFor(p) {
  const tags = [
    `<title>${esc(p.title)}</title>`,
    `<meta name="description" content="${esc(p.description)}" data-rh="true" />`,
    p.robots ? `<meta name="robots" content="${esc(p.robots)}" data-rh="true" />` : "",
    p.canonical ? `<link rel="canonical" href="${esc(p.canonical)}" data-rh="true" />` : "",
    `<meta property="og:type" content="${esc(p.ogType || "website")}" data-rh="true" />`,
    `<meta property="og:site_name" content="GoSkinly" data-rh="true" />`,
    `<meta property="og:title" content="${esc(p.title)}" data-rh="true" />`,
    `<meta property="og:description" content="${esc(p.description)}" data-rh="true" />`,
    p.canonical ? `<meta property="og:url" content="${esc(p.canonical)}" data-rh="true" />` : "",
    `<meta property="og:image" content="${esc(p.image || OG_DEFAULT)}" data-rh="true" />`,
    ...(p.extraMeta || []).map(([k, v]) => `<meta property="${esc(k)}" content="${esc(v)}" data-rh="true" />`),
    `<meta name="twitter:card" content="summary_large_image" data-rh="true" />`,
    `<meta name="twitter:title" content="${esc(p.title)}" data-rh="true" />`,
    `<meta name="twitter:description" content="${esc(p.description)}" data-rh="true" />`,
    `<meta name="twitter:image" content="${esc(p.image || OG_DEFAULT)}" data-rh="true" />`,
    ...(p.jsonLd || []).map(jsonLd),
  ];
  return tags.filter(Boolean).join("\n    ");
}

function noscriptFor(p) {
  if (!p.body) return "";
  // Plain HTML, not <noscript>: hidden for script-running browsers by a class
  // index.html sets in <head>, readable by every parser that doesn't run JS.
  return `<main class="prerender-summary">${p.body}</main>`;
}

/*
 * What the page needs to draw itself, handed over in the HTML.
 *
 * A landing page showed skeletons until two Firestore queries came back —
 * "is this slug a product?" and "what is this page?" — and only then drew its
 * heading. The heading is the page's largest paint, so Lighthouse measured a
 * render delay of 8.9s on a phone, all of it spent waiting to be told things
 * this script already knew when it wrote the file. The page reads this on its
 * first render and paints at once; the live queries still run and take over.
 */
function seedFor(p) {
  if (!p.seed) return "";
  return `<script id="__seed" type="application/json">${JSON.stringify(p.seed).replace(/</g, "\\u003c")}</script>`;
}

/*
 * The homepage's first answers, and its hero, before any JavaScript runs.
 *
 * Lighthouse on a throttled phone put the hero behind a 1.2 MB bundle, then a
 * Firestore read for the sections, then another for the slides: a render
 * delay of 2.9 seconds after the image had already arrived. Two things end
 * that. The rows the build just read go into the page, so the app's first
 * render already has the real slides (firebase-hooks starts those two queries
 * from here). And the first slide is drawn as plain HTML inside #root, in the
 * place the app will draw it — 241px down at 90vw × 60vw on a phone, 228px at
 * 600 × 400 from 768px up, measured off the running page — so it paints as
 * soon as it downloads. React replaces it on its first render with the same
 * picture in the same box, already decoded, so nothing moves.
 */
/*
 * Whether the notice bar is up, on every page. The header sits under the bar
 * and the page pads for both, so a page that guessed wrong moved 28px once
 * Firestore answered: Search Console's field CLS stayed over 0.1 on phone and
 * desktop once the BBD sale bar ended (9 Oct 2026) while still switched on.
 * The homepage already gets the whole settings doc in __homeSeed; the other
 * pages get just this (announcementLikelyShown reads it, end time included).
 */
let announcementSeed = null;
function announcementSeedFor(p) {
  if (!announcementSeed || p.homeSeed) return "";
  return `<script id="__annSeed" type="application/json">${JSON.stringify(announcementSeed).replace(/</g, "\\u003c")}</script>`;
}

function homeSeedFor(p) {
  if (!p.homeSeed) return "";
  return `<script id="__homeSeed" type="application/json">${JSON.stringify(p.homeSeed).replace(/</g, "\\u003c")}</script>`;
}

/**
 * Copies of the first hero slide's pictures, served from the site itself.
 *
 * From r2.dev the largest paint needed a second connection — DNS, TCP and TLS
 * to another host — before a byte of the picture could move, three round
 * trips a phone pays in full. From goskinly.com it rides the connection the
 * HTML already opened and sits in Cloudflare's cache beside it. The copies are
 * named after the originals, which carry their upload time, so a changed slide
 * is a new file and the old one can be cached forever. The map of original to
 * copy goes into the page seed so the slider shows the same file React-side
 * rather than downloading the picture a second time.
 */
async function localHero(first) {
  const map = {};
  const urls = [first?.imageUrl, first?.mobileImageUrl].filter((u) => typeof u === "string" && /^https:\/\//.test(u));
  await fs.mkdir(path.join(DIST, "assets"), { recursive: true });
  for (const url of [...new Set(urls)]) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const type = res.headers.get("content-type") || "";
      const ext = (url.match(/\.(webp|avif|png|jpe?g)(?:$|\?)/i)?.[1] || (type.includes("webp") ? "webp" : "")).toLowerCase();
      if (!ext) continue;
      const base = decodeURIComponent(url.split("/").pop().split("?")[0]).replace(/\.[a-z0-9]+$/i, "").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80);
      const name = `hero-${base}.${ext}`;
      await fs.writeFile(path.join(DIST, "assets", name), Buffer.from(await res.arrayBuffer()));
      map[url] = `/assets/${name}`;
    } catch { /* the shell falls back to the original URL */ }
  }
  return map;
}

function homeShell(first, local = {}) {
  if (!first?.imageUrl) return "";
  const desktop = local[first.imageUrl] || first.imageUrl;
  const mobileSrc = first.mobileImageUrl || first.imageUrl;
  const mobile = local[mobileSrc] || mobileSrc;
  return (
    `<div aria-hidden="true" class="hero-shell">` +
      `<style>.hero-shell{padding-top:241px}.hero-shell>div{width:90vw;height:60vw;border-radius:1rem;overflow:hidden;background:#f2f2f2}` +
      `.hero-shell img{width:100%;height:100%;object-fit:cover;display:block}` +
      `@media (min-width:768px){.hero-shell{padding-top:228px}.hero-shell>div{width:600px;height:400px}}</style>` +
      `<div><picture>` +
        `<source media="(max-width: 767px)" srcset="${esc(mobile)}">` +
        `<img src="${esc(desktop)}" fetchpriority="high" decoding="async" width="1200" height="800" alt="">` +
      `</picture></div>` +
    `</div>`
  );
}

/*
 * A product page's main photo, painted before the app loads.
 *
 * Lighthouse on a phone put product pages at 55 with the photo in at 7.7 s:
 * nothing named it until 1.27 MB of script had run and Firestore had answered,
 * and then it came from r2.dev at upload size over a second connection. Now
 * the HTML draws it, resized and from goskinly.com (src/lib/image-cdn.ts,
 * productMainImg — same URLs, same sizes, so the app reuses this download).
 *
 * It is drawn over the page, not inside #root: the app's first renders are a
 * skeleton while it asks Firestore for the product, and replacing the photo
 * with that would show it, take it away and show it again. The overlay copies
 * the page's own markup above the photo — header gap, breadcrumb, the "cut to
 * fit" note, the grid, the card — with the same classes, invisible except for
 * the card, so the photo sits where the app will draw it at every width. It
 * goes the moment the app's own photo has loaded, or the visitor navigates,
 * or after 15 seconds whatever happens.
 */
const R2_PUBLIC = "https://pub-db30b224c5eb4a378f7b3fd8fd5f2272.r2.dev/";
const CDN_HOST = "https://cdn.goskinly.com/";
const PRODUCT_MAIN_SIZES = "(min-width: 1024px) 432px, (min-width: 768px) 42vw, calc(100vw - 50px)";

const r2KeyOf = (url) => !url ? null
  : url.startsWith(R2_PUBLIC) ? url.slice(R2_PUBLIC.length)
  : url.startsWith(CDN_HOST) && !url.startsWith(`${CDN_HOST}cdn-cgi/`) ? url.slice(CDN_HOST.length)
  : null;
// Pictures have ready-made sizes (functions/src/imageSizes.ts); the same rules
// as src/lib/image-cdn.ts, so a preload is the very file the app asks for.
const SIZES = [240, 480, 720, 960, 1600];
const SIZED_SKIP = /^(sized|backups|resources|ai-mockups-pending|whatsapp|meesho|design-raw|design-pieces|mockup-templates|shot-references|packing)\//;
const sizedWidthOf = (key, w) => { const ws = key.startsWith("mockups/") ? SIZES.slice(0, 4) : SIZES; return ws.find((x) => x >= w) ?? ws[ws.length - 1]; };
const sizedMockup = (key, w) => /\.(webp|png|jpe?g|avif)$/i.test(key) && !SIZED_SKIP.test(key)
  ? `${CDN_HOST}sized/${sizedWidthOf(key, w)}/${key}` : null;

function productImageUrl(url, width) {
  const key = r2KeyOf(url);
  if (!key) return null;
  return sizedMockup(key, width)
    || `https://goskinly.com/cdn-cgi/image/width=${width},quality=75,format=auto,fit=scale-down,onerror=redirect/${CDN_HOST}${key}`;
}

/*
 * The buy box's first photo on a model page (model-buy-box.tsx), asked for
 * from <head>. It is the page's LCP, and without this it was only found after
 * the bundle ran and fetched /seo-data: Lighthouse put 82% of a mobile LCP in
 * "load delay". The URLs and sizes are the component's own (image-cdn.ts
 * responsiveImg, widths 480/720/960), so the preload is the download it uses.
 */
const BUY_BOX_SIZES = "(min-width: 768px) 560px, calc(100vw - 24px)";
function buyBoxPhoto(url) {
  const key = r2KeyOf(url);
  if (!key) return null;
  if (sizedMockup(key, 480)) {
    // responsiveImg(url, [480, 720, 960]) in model-buy-box.tsx, through the same mapping.
    const ws = [...new Set([480, 720, 960].map((w) => sizedWidthOf(key, w)))].sort((a, b) => a - b);
    return { src: `${CDN_HOST}sized/${sizedWidthOf(key, 720)}/${key}`, srcset: ws.map((w) => `${CDN_HOST}sized/${w}/${key} ${w}w`).join(", "), sizes: BUY_BOX_SIZES };
  }
  const at = (w) => `${CDN_HOST}cdn-cgi/image/width=${w},quality=75,format=auto,fit=scale-down,onerror=redirect/${key}`;
  return { src: at(720), srcset: [480, 720, 960].map((w) => `${at(w)} ${w}w`).join(", "), sizes: BUY_BOX_SIZES };
}

/**
 * A model page's first screen before the app: its H1 and the buy box's photo.
 *
 * The buy box is drawn by React after the bundle, the page's data and the
 * buy-box chunk have all arrived, one after another; the photo itself was in
 * by 1 s and then waited 4.5 s to be shown (Lighthouse mobile LCP 6.9 s,
 * 21 Nov 2026). This overlay is the same markup with the same classes, so it
 * lands where the app's own copy will, and heroFirst holds the bundle back
 * until the photo has been painted. It goes as soon as the app's photo is on
 * screen. The H1 sits on the page colour so the app's H1 under it never shows
 * twice; the rest of the buy box is invisible room.
 */
/**
 * /real-photos' first row before the app (src/pages/real-photos/page.tsx): the
 * same markup, everything but the photos invisible, so they land where the
 * app's own will; gone once the app's first photo is on screen. The grid was
 * the page's largest paint and React drew it only after the whole bundle
 * (Lighthouse mobile LCP 6-8 s, 22 Nov 2026).
 */
function realPhotosShell({ count, photos }) {
  const sizes = "(min-width: 1024px) 25vw, (min-width: 768px) 33vw, 50vw";
  const card = (ph) =>
    `<div class="overflow-hidden rounded-2xl border-2 border-transparent text-left">` +
      `<div class="relative aspect-[4/5] overflow-hidden bg-muted" style="visibility:visible">` +
        `<img src="${esc(ph.src)}" srcset="${esc(ph.srcset)}" sizes="${sizes}" fetchpriority="high" decoding="async" alt="" class="h-full w-full object-cover">` +
      `</div>` +
      `<div class="p-2.5"><p class="truncate text-[13px] font-bold">&nbsp;</p><p class="truncate text-[11px]">&nbsp;</p></div>` +
    `</div>`;
  return (
    `<div id="__photoShell" aria-hidden="true" style="position:absolute;top:0;left:0;right:0;z-index:30;pointer-events:none">` +
      `<div class="container mx-auto px-4 pb-16 pt-28"><div style="visibility:hidden">` +
        `<div class="mx-auto max-w-3xl text-center">` +
          `<span class="inline-flex items-center gap-1.5 rounded-full border-2 border-ink px-3 py-1 text-xs font-extrabold"><span class="inline-block size-3.5"></span> Straight from our packing table</span>` +
          `<div class="mt-4 text-3xl font-extrabold tracking-tight md:text-5xl">Real photos, real orders</div>` +
          `<p class="mt-3 md:text-lg">${count} skins printed and cut for a customer's exact device, photographed before it shipped. No renders, no filters.</p>` +
        `</div>` +
        `<div class="-mx-4 mt-8 flex gap-2 overflow-hidden px-4 pb-1"><span class="shrink-0 rounded-full border-2 px-3.5 py-1.5 text-sm font-bold">All</span></div>` +
        `<div class="mt-6 grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4">${photos.map(card).join("")}</div>` +
      `</div></div>` +
    `</div>` +
    `<script>(function(){var t0=Date.now(),p=location.pathname;function done(){var s=document.getElementById("__photoShell");if(s)s.remove();clearInterval(iv)}` +
    `var iv=setInterval(function(){if(location.pathname!==p||Date.now()-t0>15000)return done();` +
    `var m=document.querySelector("#root main img");if(m&&m.complete&&m.naturalWidth)(document.hidden?done():requestAnimationFrame(function(){requestAnimationFrame(done)}))},100)})();</script>`
  );
}

function modelShell({ h1, intro, photo }) {
  return (
    `<div id="__photoShell" aria-hidden="true" style="position:absolute;top:0;left:0;right:0;z-index:30;pointer-events:none">` +
      // The header's room: its spacer and the latest-models strip, 56px taller from md (site-header.tsx).
      `<div class="h-24"></div><div class="border-y border-transparent"><div class="hidden md:block h-14"></div></div>` +
      `<div class="bg-background"><div class="container mx-auto max-w-6xl px-3 pt-5 sm:px-4 md:pt-8">` +
        `<div class="text-2xl font-extrabold leading-tight sm:text-3xl md:text-4xl">${esc(h1)}</div>` +
        (intro ? `<p class="mt-1.5 line-clamp-2 text-sm text-muted-foreground md:text-base">${esc(intro)}</p>` : "") +
      `</div></div>` +
      `<div class="container mx-auto max-w-6xl px-3 sm:px-4 pb-8 pt-4 md:pb-12 md:pt-6">` +
        `<div class="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-10"><div>` +
          `<div class="sticker relative overflow-hidden rounded-3xl border-2 border-ink bg-card">` +
            `<img src="${esc(photo.src)}" srcset="${esc(photo.srcset)}" sizes="${esc(photo.sizes)}" ` +
              `fetchpriority="high" decoding="async" width="960" height="960" alt="" class="aspect-square w-full object-contain">` +
          `</div>` +
        `</div><div></div></div>` +
      `</div>` +
    `</div>` +
    `<script>(function(){var t0=Date.now(),p=location.pathname;function done(){var s=document.getElementById("__photoShell");if(s)s.remove();clearInterval(iv)}` +
    `var iv=setInterval(function(){if(location.pathname!==p||Date.now()-t0>15000)return done();` +
    `var m=document.querySelector('#root section[aria-label^="Buy"] img');if(m&&m.complete&&m.naturalWidth)(document.hidden?done():requestAnimationFrame(function(){requestAnimationFrame(done)}))},100)})();</script>`
  );
}

function productPhoto(url) {
  const small = url && productImageUrl(url, 640);
  if (!small) return null;
  const smallW = Number(small.match(/\/sized\/(\d+)\//)?.[1]) || 640;
  return { src: small, srcset: `${small} ${smallW}w, ${productImageUrl(url, 960)} 960w`, sizes: PRODUCT_MAIN_SIZES };
}

function productShell(s) {
  const note = s.isSkin
    ? `<div class="mb-5 flex items-center gap-3 rounded-2xl border-2 border-ink/15 p-3.5" style="visibility:hidden">` +
        `<span class="inline-flex size-9 shrink-0"></span>` +
        `<p class="text-[13px] leading-snug sm:text-sm"><span class="font-semibold">Cut to fit your exact model.</span> ` +
        `<span>Pick your device and we print and cut this design for it — the photo shows the design, not your model.</span></p>` +
      `</div>`
    : "";
  return (
    `<div id="__photoShell" aria-hidden="true" style="position:absolute;top:0;left:0;right:0;z-index:30;pointer-events:none">` +
      `<div class="relative px-4 pb-12" style="padding-top:104px"><div class="relative container mx-auto max-w-6xl">` +
        `<div class="mb-3 py-1 text-[13px]" style="visibility:hidden">&nbsp;</div>` +
        note +
        `<div class="grid md:grid-cols-[45%_1fr] lg:grid-cols-[450px_1fr] gap-6 md:gap-8"><div>` +
          `<div class="rounded-3xl border-2 border-ink/15 bg-card p-1.5"><div class="space-y-3">` +
            `<div class="aspect-square overflow-hidden rounded-xl bg-muted border border-border relative">` +
              `<img src="${esc(s.photo.src)}" srcset="${esc(s.photo.srcset)}" sizes="${esc(s.photo.sizes)}" ` +
                `fetchpriority="high" decoding="async" width="640" height="640" alt="" class="w-full h-full object-cover">` +
            `</div>` +
          `</div></div>` +
        `</div><div></div></div>` +
      `</div></div>` +
    `</div>` +
    // Padded for the notice bar (92 + 12); 28px less when the page's
    // __annSeed says the bar is off or over, so the photo stays put when
    // the app's own copy replaces it.
    `<script>(function(){try{var a=JSON.parse(document.getElementById("__annSeed").textContent);` +
    `if(!a.enabled||!a.text||(a.endsAt&&Date.now()>a.endsAt)||sessionStorage.getItem("skinly_announcement_dismissed")==="1")` +
    `document.querySelector("#__photoShell > div").style.paddingTop="76px"}catch(e){}})();</script>` +
    `<script>(function(){var t0=Date.now(),p=location.pathname;function done(){var s=document.getElementById("__photoShell");if(s)s.remove();clearInterval(iv)}` +
    `var iv=setInterval(function(){if(location.pathname!==p||Date.now()-t0>15000)return done();` +
    `var m=document.querySelector("#root [data-main-photo]");if(m&&m.complete&&m.naturalWidth)(document.hidden?done():requestAnimationFrame(function(){requestAnimationFrame(done)}))},100)})();</script>`
  );
}

/**
 * On the homepage, the app's code waits for the hero picture.
 *
 * The picture is in the HTML now, but the bundle was requested at the same
 * instant — 440 KB of script against a 50 KB image on one phone connection.
 * The bytes share the pipe, so the hero arrived last, and on a throttled phone
 * that was the whole of the largest-paint time. The shell is only a picture:
 * nothing on it needs the code until it has been seen. So the script tags are
 * lifted out and put back once the picture has been painted — the frame after
 * it loads, because "loaded" is not "on screen": when the bundle landed right
 * behind the picture, a second of script evaluation ran first and the hero
 * sat decoded but unpainted. A failed picture boots at once, and a ceiling of
 * 2.5 seconds keeps a slow image from holding the app hostage. The total
 * download is the same; the order is the one the visitor sees.
 */
function heroFirst(html, { selector = ".hero-shell img", keepCss = false } = {}) {
  const mod = html.match(/<script type="module" crossorigin src="([^"]+)"><\/script>\s*/);
  if (!mod) return html;
  const preloads = [...html.matchAll(/<link rel="modulepreload" crossorigin href="([^"]+)">\s*/g)];
  html = html.replace(mod[0], "");
  for (const m of preloads) html = html.replace(m[0], "");
  // The stylesheet stops blocking the first paint too: the shell carries its
  // own inline style and needs none of it, and PageSpeed charged 550 ms of
  // render-blocking to it. The app still never renders unstyled — the boot
  // below waits for the sheet as well as the picture.
  const css = keepCss ? null : html.match(/<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)">/);
  if (css) {
    html = html.replace(css[0],
      `<link rel="preload" as="style" crossorigin href="${css[1]}" id="__appCss" onload="this.onload=null;this.rel='stylesheet'">` +
      `<noscript><link rel="stylesheet" crossorigin href="${css[1]}"></noscript>`);
  }
  const boot =
    `<script>(function(){var d=false,t0=Date.now();function css(){var l=document.getElementById("__appCss");return !l||(l.rel==="stylesheet"&&!!l.sheet)}` +
    `function go(){if(d)return;if(!css()&&Date.now()-t0<6000){requestAnimationFrame(go);return}d=true;` +
    `${JSON.stringify(preloads.map((m) => m[1]))}.forEach(function(h){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=h;document.head.appendChild(l)});` +
    `var s=document.createElement("script");s.type="module";s.crossOrigin="";s.src=${JSON.stringify(mod[1])};document.head.appendChild(s)}` +
    `function painted(){requestAnimationFrame(function(){setTimeout(go,0)})}` +
    // The ceiling is set first: in a background tab requestAnimationFrame
    // never runs, so a picture already complete when this ran used to wait
    // for the tab to be shown before the app started at all.
    `setTimeout(go,2500);var i=document.querySelector(${JSON.stringify(selector)});if(!i){go();return}if(i.complete){painted();return}` +
    `i.addEventListener("load",painted);i.addEventListener("error",go);` +
    `setTimeout(function(){var l=document.getElementById("__appCss");if(l&&l.rel!=="stylesheet")l.rel="stylesheet"},4000)})();</script>`;
  return html.replace("</body>", `${boot}\n</body>`);
}

function render(template, p) {
  let html = template.replace(/<title>[\s\S]*?<\/title>\s*/, "");
  // The product photo is asked for first thing in <head>, ahead of the
  // stylesheet and the bundle it would otherwise queue behind.
  const ph = p.photoShell?.photo || p.lcpPhoto;
  const photoPreload = (ph
    ? `<link rel="preload" as="image" imagesrcset="${esc(ph.srcset)}" imagesizes="${esc(ph.sizes)}" fetchpriority="high" />\n    `
    : "") + (p.dataPreload
    ? `<link rel="preload" as="fetch" crossorigin="anonymous" href="${esc(p.dataPreload)}" />\n    `
    : "");
  html = html.replace("<!--seo-head-->", photoPreload + headFor(p));
  html = html.replace("<!--seo-body-->", noscriptFor(p) + seedFor(p) + homeSeedFor(p) + announcementSeedFor(p));
  if (p.rootHtml) {
    html = html.replace('<div id="root"></div>', `<div id="root">${p.rootHtml}</div>`);
    html = heroFirst(html);
  }
  if (p.realShell) {
    html = html.replace('<div id="root"></div>', `<div id="root"></div>${realPhotosShell(p.realShell)}`);
    html = heroFirst(html, { selector: "#__photoShell img", keepCss: true });
  }
  if (p.modelShell) {
    html = html.replace('<div id="root"></div>', `<div id="root"></div>${modelShell(p.modelShell)}`);
    html = heroFirst(html, { selector: "#__photoShell img", keepCss: true });
  }
  if (p.photoShell) {
    html = html.replace('<div id="root"></div>', `<div id="root"></div>${productShell(p.photoShell)}`);
    // The stylesheet stays blocking here: the overlay is laid out by it.
    html = heroFirst(html, { selector: "#__photoShell img", keepCss: true });
  }
  // The hero image is only the LCP on the homepage; anywhere else the preload
  // is a wasted download on the most constrained connection.
  if (!p.keepHero) html = html.replace(/\s*<link rel="preload" as="image" data-hero[^>]*>/g, "");
  // The preload names the same file the shell shows, or it is a second
  // download of the hero from the other host.
  for (const [orig, local] of Object.entries(p.homeSeed?.heroLocal || {})) {
    html = html.split(`href="${esc(orig)}"`).join(`href="${local}"`).split(`href="${orig}"`).join(`href="${local}"`);
  }
  return html;
}

async function writePage(route, html) {
  const rel = route === "/" ? "index.html" : `${route.replace(/^\/+/, "")}.html`;
  const file = path.join(DIST, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, html);
}

const breadcrumbLd = (items) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map((c, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name: c.name,
    item: c.url,
  })),
});

const crumbLinks = (items) =>
  `<nav>${items
    .slice(0, -1)
    .map((c) => `<a href="${esc(c.url)}">${esc(c.name)}</a>`)
    .join(" › ")}</nav>`;

// ─── pages ────────────────────────────────────────────────────────────────────

/**
 * What the three hand-written pages can say about the real catalogue.
 *
 * The landing pages carry ~940 words of their own in the HTML a crawler is
 * served, and product pages ~310. The homepage carried 50, /products 33 and
 * /devices 9 — everything else arrived only after React had run and fetched
 * from Firestore. Google does render, but these are the three most important
 * URLs on the site, and they were the three with nothing in them.
 *
 * Nothing here is written by hand: the gadget counts, brand counts and design
 * total are read from the same catalogue the rest of the build uses, so they
 * cannot drift from what the shop actually sells.
 */
function siteHub(active, models, seoSlugs) {
  const byGadget = new Map();
  for (const p of active) {
    const g = p.gadgetCategory;
    if (!g) continue;
    byGadget.set(g, (byGadget.get(g) || 0) + 1);
  }
  const gadgets = [...byGadget.entries()]
    .filter(([g]) => GADGET_PAGES[g])
    .sort((a, b) => b[1] - a[1])
    .map(([gadget, count]) => ({ gadget, count, href: GADGET_PAGES[gadget] }));

  const byBrand = new Map();
  for (const m of models) {
    if (!m?.brandName || m.isActive === false) continue;
    const row = byBrand.get(m.brandName) || { models: 0, gadgets: new Set() };
    row.models += 1;
    if (m.category) row.gadgets.add(m.category);
    byBrand.set(m.brandName, row);
  }
  const brands = [...byBrand.entries()]
    .sort((a, b) => b[1].models - a[1].models)
    .map(([brand, row]) => {
      // A brand hub exists only where a page was written for it; a link to a
      // page this build does not produce is a 404 with extra steps.
      const slug = `${slugify(brand)}-skins`;
      return { brand, models: row.models, href: seoSlugs.has(slug) ? `/${slug}` : null };
    });

  return { gadgets, brands, designs: active.length, models: models.filter((m) => m.isActive !== false).length };
}

const hubList = (items) => items.length ? `<ul>${items.join("")}</ul>` : "";

/*
 * /guides and every article on it: the hand-written ones (src/content/guides.mjs)
 * and the published ones the writer made (functions/src/guidesAuto.ts). The
 * whole article goes into the HTML, with Article, FAQPage and BreadcrumbList,
 * so a crawler or an AI reader gets everything a person sees.
 */
function guidePages(guides) {
  const bySlug = new Map(guides.map((g) => [g.slug, g]));
  const hub = {
    route: "/guides",
    title: GUIDES_META.title,
    description: GUIDES_META.description,
    canonical: `${SITE}/guides`,
    priority: "0.7",
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "GoSkinly skin guides",
      url: `${SITE}/guides`,
      hasPart: guides.map((g) => ({ "@type": "Article", headline: g.title, url: `${SITE}/guides/${g.slug}` })),
    }],
    body:
      `<h1>Everything about device skins</h1><p>${esc(GUIDES_META.description)}</p>` +
      GUIDE_CLUSTERS.map((c) => {
        const items = guides.filter((g) => g.cluster === c.id);
        return items.length
          ? `<h2>${esc(c.name)}</h2><p>${esc(c.blurb)}</p><ul>${items.map((g) => `<li><a href="${SITE}/guides/${esc(g.slug)}">${esc(g.title)}</a> — ${esc(g.description)}</li>`).join("")}</ul>`
          : "";
      }).join(""),
  };
  const articles = guides.map((g) => {
    const cover = g.cover ? imageOf(g, g.cover) : null;
    return {
      route: `/guides/${g.slug}`,
      title: g.metaTitle || `${g.title} | GoSkinly`,
      description: g.description,
      canonical: `${SITE}/guides/${g.slug}`,
      priority: "0.6",
      ogType: "article",
      ...(cover ? { image: `${SITE}${cover.src}` } : {}),
      extraMeta: [["article:modified_time", g.updated]],
      jsonLd: guideJsonLd(g),
      body: guideBodyHtml(g, bySlug),
    };
  });
  return [hub, ...articles];
}

/** Hand-written guides first; a generated one never replaces one of them. */
function allGuides(auto = []) {
  const own = new Set(GUIDES.map((g) => g.slug));
  return [...GUIDES, ...auto.filter((g) => g?.slug && !own.has(g.slug))];
}

function staticPages(hub, home = null, stats = null, guides = GUIDES) {
  // The live counts (catalogueStats), the same ones the homepage seed carries.
  const HOME_META = homeMeta(stats);
  const homeDescription = HOME_META.description;
  const productsDescription = PRODUCTS_META.description;
  const policy = (slug, title, description) => ({
    route: `/policies/${slug}`,
    title,
    description,
    canonical: `${SITE}/policies/${slug}`,
    priority: slug === "shipping" || slug === "returns" ? "0.4" : "0.3",
  });
  return [
    {
      route: "/",
      title: HOME_META.title,
      description: homeDescription,
      canonical: `${SITE}/`,
      keepHero: true,
      ...(home ? { homeSeed: home.seed, rootHtml: home.shell } : {}),
      priority: "1.0",
      jsonLd: [
        // Shared with Index.tsx's Helmet (src/lib/category-paths.mjs).
        ORGANIZATION_LD,
        {
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "GoSkinly",
          url: SITE,
          potentialAction: {
            "@type": "SearchAction",
            target: { "@type": "EntryPoint", urlTemplate: `${SITE}/products?search={search_term_string}` },
            "query-input": "required name=search_term_string",
          },
        },
        // The homepage FAQ (shown on the page from the same list, Index.tsx).
        HOME_FAQ_LD,
      ],
      body:
        `<h1>${esc(HOME_META.heading)}</h1><p>${esc(homeDescription)}</p>` +
        (hub
          ? `<p>${hub.designs} designs, cut for ${hub.models} models across ${hub.brands.length} brands.</p>` +
            `<h2>Shop by gadget</h2>` +
            hubList(hub.gadgets.map((g) =>
              `<li><a href="${SITE}${esc(g.href)}">${esc(gadgetLabel(g.gadget) || g.gadget)} skins</a> <span>(${g.count} designs)</span></li>`)) +
            `<h2>Shop by category</h2>` +
            hubList(Object.values(CATEGORY_PAGES).map((c) =>
              `<li><a href="${SITE}${esc(c.path)}">${esc(c.heading)}</a></li>`)) +
            `<h2>Brands we cut for</h2>` +
            hubList(hub.brands.slice(0, 40).map((b) =>
              b.href
                ? `<li><a href="${SITE}${esc(b.href)}">${esc(b.brand)} skins</a> <span>(${b.models} models)</span></li>`
                : `<li>${esc(b.brand)} <span>(${b.models} models)</span></li>`))
          : "") +
        `<p><a href="${SITE}/products">Shop all skins</a> · <a href="${SITE}/devices">Supported devices</a> · <a href="${SITE}/guides">Skin guides</a></p>` +
        `<h2>Questions people ask</h2>` +
        HOME_FAQS.map((f) => `<h3>${esc(f.question)}</h3><p>${esc(f.answer)}</p>`).join(""),
    },
    {
      route: "/products",
      title: PRODUCTS_META.title,
      description: productsDescription,
      canonical: `${SITE}/products`,
      priority: "0.9",
      body:
        `<h1>Shop</h1><p>${esc(productsDescription)}</p>` +
        (hub
          ? `<p>${hub.designs} designs in stock across ${hub.gadgets.length} gadget types.</p>` +
            `<h2>Categories</h2>` +
            hubList(Object.values(CATEGORY_PAGES).map((c) =>
              `<li><a href="${SITE}${esc(c.path)}">${esc(c.heading)}</a> — ${esc(clip(c.description, 110))}</li>`)) +
            `<h2>Skins by gadget</h2>` +
            hubList(hub.gadgets.map((g) =>
              `<li><a href="${SITE}${esc(g.href)}">${esc(gadgetLabel(g.gadget) || g.gadget)} skins</a> <span>(${g.count} designs)</span></li>`))
          : ""),
    },
    {
      route: "/devices",
      title: "Supported Devices & Models | GoSkinly",
      description:
        "Browse all phone, laptop, tablet, and gadget models supported by GoSkinly. Find your device and shop custom-cut vinyl skins starting ₹149. Free shipping from ₹299.",
      canonical: `${SITE}/devices`,
      priority: "0.9",
      body:
        `<h1>Supported devices</h1>` +
        (hub
          ? `<p>Every skin is printed and cut for one model. We cut for ${hub.models} models across ` +
            `${hub.brands.length} brands — pick yours and the listing narrows to what fits it.</p>` +
            `<h2>By brand</h2>` +
            hubList(hub.brands.map((b) =>
              b.href
                ? `<li><a href="${SITE}${esc(b.href)}">${esc(b.brand)} skins</a> <span>(${b.models} models)</span></li>`
                : `<li>${esc(b.brand)} <span>(${b.models} models)</span></li>`)) +
            `<h2>By gadget</h2>` +
            hubList(hub.gadgets.map((g) =>
              `<li><a href="${SITE}${esc(g.href)}">${esc(gadgetLabel(g.gadget) || g.gadget)} skins</a> <span>(${g.count} designs)</span></li>`))
          : ""),
    },
    {
      // Every photo taken at the packing table (src/pages/real-photos/page.tsx).
      route: "/real-photos",
      title: "Real Photos of Our Skins, Cut for Real Orders | GoSkinly",
      description:
        "Photos of GoSkinly skins taken while packing real orders — every design printed and cut for the customer's exact phone, laptop or gadget.",
      canonical: `${SITE}/real-photos`,
      priority: "0.6",
      body:
        `<h1>Real photos, real orders</h1>` +
        `<p>Every skin here was printed and cut for a customer's exact device and photographed at our packing table before it shipped.</p>` +
        `<p><a href="${SITE}/products">Shop all skins</a></p>`,
    },
    {
      // The designs of the last weeks (src/pages/new-arrivals/page.tsx).
      route: "/new-arrivals",
      title: "New Arrivals: Latest Phone Skin Designs | GoSkinly",
      description:
        "The newest GoSkinly phone skins: fresh Matte and 3D textured designs, cut for your exact phone model. See what just landed.",
      canonical: `${SITE}/new-arrivals`,
      priority: "0.7",
      body:
        `<h1>New arrivals</h1>` +
        `<p>The latest skin designs, each cut for your exact phone model.</p>` +
        `<p><a href="${SITE}/products">Shop all skins</a></p>`,
    },
    {
      // The install guide (src/pages/how-to-apply/page.tsx), with the steps
      // and the YouTube walkthrough as structured data.
      route: "/how-to-apply",
      title: "How to Apply Your Skinly Skin — Step-by-Step Guide & Video | GoSkinly",
      description: "Apply your Skinly skin bubble-free with the install kit: clean with the wipes, lift dust, start from the bottom ports, press with the squeegee, set the corners. Watch the video guide.",
      canonical: `${SITE}/how-to-apply`,
      priority: "0.6",
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "HowTo",
          name: "How to apply a Skinly skin",
          totalTime: "PT10M",
          tool: ["Wet and dry wipes", "Dust absorber", "Squeegee", "Microfiber cloth"].map((name) => ({ "@type": "HowToTool", name })),
          step: [
            ["Clean with the wet and dry wipes", "Take off the case, wipe the back of the phone with the wet wipe and then the dry wipe until it is clean and dry."],
            ["Lift the dust with the dust absorber", "Dab the dust absorber over the back to pick up tiny dust specks, the most common cause of bubbles."],
            ["Start at the bottom: ports and speakers", "Begin from the bottom edge and line up the bottom ports and speaker cut-outs exactly."],
            ["Press it flat with the squeegee", "Work upwards with the squeegee, pressing the skin flat onto the back of the phone."],
            ["Fine-tune around the camera", "Make small adjustments around the camera cut-out until it sits exactly over the lenses."],
            ["Fold and press the sides", "Press the sides down along the edges of the phone."],
            ["Set the corners with a little heat", "On a full body wrap, hold a lighter, matchstick or hair dryer 1-2 cm from each corner flap for about 2 seconds so it sticks, then press it down."],
            ["Final wipe with the microfiber cloth", "Press the whole skin firmly and wipe it with the microfiber cloth."],
          ].map(([name, text], i) => ({ "@type": "HowToStep", position: i + 1, name, text })),
          video: { "@id": `${SITE}/how-to-apply#video` },
        },
        {
          "@context": "https://schema.org",
          "@type": "VideoObject",
          "@id": `${SITE}/how-to-apply#video`,
          name: "How to Apply Skinly Phone Skins",
          description: "A step-by-step walkthrough of applying a Skinly skin to a phone.",
          thumbnailUrl: "https://i.ytimg.com/vi/kP2ywckzWXA/maxresdefault.jpg",
          uploadDate: "2024-11-10T22:37:32-08:00",
          duration: "PT5M27S",
          embedUrl: "https://www.youtube.com/embed/kP2ywckzWXA",
          contentUrl: "https://www.youtube.com/watch?v=kP2ywckzWXA",
        },
      ],
      body:
        `<h1>How to apply your Skinly skin</h1>` +
        `<p>A few minutes, no bubbles, with the install kit in your box: wet and dry wipes, a dust absorber, a squeegee and a microfiber cloth.</p>` +
        `<ol><li>Clean with the wet and dry wipes.</li><li>Lift the dust with the dust absorber.</li><li>Start at the bottom: line up the ports and speakers.</li><li>Press it flat with the squeegee.</li><li>Fine-tune around the camera.</li><li>Fold and press the sides.</li><li>Full body wrap: set the corners with a little heat.</li><li>Final wipe with the microfiber cloth.</li></ol>` +
        `<p><a href="https://www.youtube.com/watch?v=kP2ywckzWXA">Watch the video guide</a> · <a href="${SITE}/guides/skin-care-cleaning-and-removal">Care and removal</a> · <a href="${SITE}/guides">All skin guides</a> · <a href="${SITE}/products">Shop skins</a></p>`,
    },
    {
      // Who is behind the shop (src/pages/about/page.tsx): what AI answers and
      // Google's quality raters look for — a real business, a place, a process.
      route: "/about",
      title: "About GoSkinly — Vinyl Skins Cut to Fit Your Exact Device | GoSkinly",
      description: "GoSkinly by Mad House Media, Agra: printed vinyl skins precision-cut to the exact model of phone, laptop, console or camera, made to order and shipped across India.",
      canonical: `${SITE}/about`,
      priority: "0.5",
      jsonLd: [{
        "@context": "https://schema.org",
        "@type": "AboutPage",
        name: "About GoSkinly",
        url: `${SITE}/about`,
        mainEntity: {
          "@type": "Organization",
          name: "GoSkinly",
          legalName: "Mad House Media",
          url: SITE,
          logo: `${SITE}/logo.webp`,
          address: { "@type": "PostalAddress", addressLocality: "Agra", addressRegion: "Uttar Pradesh", postalCode: "282003", addressCountry: "IN" },
          contactPoint: { "@type": "ContactPoint", contactType: "customer service", telephone: "+91-9761011121", email: "prgoskinly@gmail.com", areaServed: "IN", availableLanguage: ["English", "Hindi"] },
        },
      }],
      body:
        `<h1>About GoSkinly</h1>` +
        `<p>GoSkinly makes printed vinyl skins for phones, laptops, tablets, consoles, cameras, lenses, drones and chargers. It is run by Mad House Media from Agra, Uttar Pradesh, and ships across India.</p>` +
        `<h2>How a skin is made</h2>` +
        `<ol><li>You choose a design and your exact device model.</li><li>The design is printed on vinyl and cut on a plotter from that model's own template, with openings for the cameras, ports and buttons.</li><li>It is packed with an install kit (wipes, dust absorber, squeegee, microfiber cloth) and dispatched in 2–3 business days.</li></ol>` +
        `<h2>What a skin does — and doesn't</h2>` +
        `<p>A skin changes how your device looks and protects the surface from scratches and scuffs. It is a thin wrap, so it does not protect against drops. It peels off cleanly without residue.</p>` +
        `<h2>Finishes</h2><p>Matte, 3D textured, embossed and transparent (Tranzy) finishes; full body wraps for phones cover the back and sides.</p>` +
        `<h2>Buying from us</h2><ul><li>Free shipping from ₹299 within India.</li><li>Claims for a wrong, missing or damaged item within 48 hours of delivery, with one uncut unboxing video showing the label — every parcel is packed on camera.</li><li>Every review on the site comes from a delivered order.</li></ul>` +
        `<h2>Contact</h2><p>WhatsApp +91 97610 11121 · prgoskinly@gmail.com · Agra, Uttar Pradesh 282003, India.</p>` +
        `<p><a href="${SITE}/how-to-apply">How to apply a skin</a> · <a href="${SITE}/guides">Skin guides</a> · <a href="${SITE}/real-photos">Real photos</a> · <a href="${SITE}/reviews">Customer reviews</a> · <a href="${SITE}/products">Shop</a></p>`,
    },
    {
      // Every approved review (src/pages/reviews/page.tsx).
      route: "/reviews",
      title: "Customer Reviews | GoSkinly",
      description: "Reviews and photos from verified GoSkinly buyers — every review is tied to a delivered order.",
      canonical: `${SITE}/reviews`,
      priority: "0.6",
      body:
        `<h1>Customer reviews</h1>` +
        `<p>Every review here comes from a delivered GoSkinly order.</p>` +
        `<p><a href="${SITE}/products">Shop all skins</a> · <a href="${SITE}/real-photos">Real photos</a></p>`,
    },
    ...guidePages(guides),
    policy("privacy", "Privacy Policy | GoSkinly",
      "Read GoSkinly's privacy policy. We are committed to protecting your personal information and data privacy."),
    policy("terms", "Terms of Service | GoSkinly",
      "Read GoSkinly's terms of service. Understand your rights and our policies when shopping for vinyl device skins."),
    policy("shipping", "Shipping Policy | GoSkinly",
      "GoSkinly shipping policy — delivery across India, free shipping from ₹299. Learn about delivery times and order tracking."),
    policy("returns", "Returns & Refund Policy | GoSkinly",
      "GoSkinly returns and refund policy. Easy returns, hassle-free refunds on vinyl device skins."),
  ];
}

function magnetoPage(products, variantsByProduct) {
  const p = products.find((x) => x.slug === "magneto-x-type-c-ssd-enclosure-with-m-2-nvme-support");
  const variants = p ? (variantsByProduct.get(p._id) || []) : [];
  const prices = variants.map((v) => Number(v.price)).filter((n) => n > 0);
  const from = prices.length ? Math.min(...prices) : null;
  const inStock = variants.some((v) => Number(v.inventoryQuantity ?? v.stock ?? 1) > 0);
  const image = p ? (p.images || []).map((i) => i?.url).find(liveImage) : undefined;
  const description =
    `Magneto X — a Type-C SSD enclosure that takes M.2 NVMe drives up to 4TB.` +
    (from ? ` From ₹${from}.` : "") +
    " Free shipping from ₹299.";
  // The page's own facts (src/pages/magneto-x/page.tsx: hero, specs, features, in the box),
  // in the HTML before JavaScript runs — it held one sentence, too thin for search or AI answers.
  const facts = [
    "69.5 × 69 × 11.4mm aluminium disc that snaps to the back of the phone (MagSafe, or the adhesive magnet ring included for any phone).",
    "Takes any M.2 NVMe SSD in 2230 or 2242 size, up to 4TB (M key or B+M key). Ships empty: you fit your own SSD.",
    "USB 3.1 Gen 2, 10Gbps over Type-C, backward compatible with USB 3.0.",
    "100W PD passthrough: charges the phone while the drive is connected.",
    "Plug and play on Android, Windows, Mac and Linux; no drivers, hot-swappable.",
    "The aluminium body is the heatsink, so it does not throttle mid-transfer.",
  ];
  const box = ["Magneto X enclosure", "Adhesive magnet ring", "Type-C braided cable", "USB-A adapter", "Screwdriver + screws", "Thermal pad"];
  return {
    route: "/magneto-x",
    title: "Magneto X Type-C SSD Enclosure (M.2 NVMe, up to 4TB) | GoSkinly",
    description,
    canonical: `${SITE}/magneto-x`,
    image,
    priority: "0.8",
    ...(p && from ? {
      jsonLd: [{
        "@context": "https://schema.org",
        "@type": "Product",
        name: "Magneto X Type-C SSD Enclosure (M.2 NVMe, up to 4TB)",
        description: `${description} ${facts.join(" ")}`,
        ...(image ? { image } : {}),
        ...(variants[0]?.sku ? { sku: variants[0].sku } : {}),
        brand: { "@type": "Brand", name: "Magneto" },
        offers: {
          "@type": "Offer", price: from, priceCurrency: "INR",
          availability: inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          url: `${SITE}/products/${p.slug}`, seller: { "@type": "Organization", name: "GoSkinly" },
        },
      }],
    } : {}),
    body:
      `<h1>Magneto X — your phone just grew a hard drive</h1><p>${esc(description)}</p>` +
      `<p>A 69mm aluminium disc that snaps to the back of your phone and turns it into up to 4TB of NVMe storage, at 10Gbps, while it charges.</p>` +
      `<h2>Specifications</h2><ul>${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` +
      `<h2>In the box</h2><ul>${box.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` +
      `<p>First use on Android: turn on USB file transfer once and it is remembered.</p>` +
      (p ? `<p><a href="${SITE}/products/${esc(p.slug)}">Buy Magneto X${from ? ` from ₹${from}` : ""}</a></p>` : ""),
  };
}

/**
 * @param links  where this design can also be read about: the landing pages
 *   whose device it fits, and a few designs like it. Both were absent, which
 *   left every one of 1,717 product pages with three links on it — home, its
 *   category, and a query-string filter Google does not index.
 */
/**
 * The star rating Google shows beside a result, from reviews people wrote.
 *
 * Only real ones: a rating emitted for a product nobody reviewed is a
 * structured-data violation, and the markup has to agree with what the page
 * itself displays. So this returns nothing at all until a product has a
 * review, and the numbers come from the same `reviews` rows the product page
 * renders.
 */
function ratingFor(reviews) {
  const rated = (reviews || []).filter((r) => Number(r.rating) >= 1 && Number(r.rating) <= 5);
  if (!rated.length) return {};
  const mean = rated.reduce((sum, r) => sum + Number(r.rating), 0) / rated.length;
  return {
    aggregateRating: {
      "@type": "AggregateRating",
      ratingValue: Math.round(mean * 10) / 10,
      reviewCount: rated.length,
      bestRating: 5,
      worstRating: 1,
    },
    review: rated
      .filter((r) => String(r.comment || "").trim())
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, 5)
      .map((r) => ({
        "@type": "Review",
        reviewRating: { "@type": "Rating", ratingValue: Number(r.rating), bestRating: 5, worstRating: 1 },
        author: { "@type": "Person", name: String(r.userName || "Verified buyer").slice(0, 60) },
        reviewBody: clip(stripHtml(r.comment), 400),
        ...(isoDate(r.createdAt) ? { datePublished: isoDate(r.createdAt).slice(0, 10) } : {}),
      })),
  };
}

function productPage(p, variants, categoryNames, shipping, links = {}, reviews = []) {
  const url = `${SITE}/products/${p.slug}`;
  const priced = variants.filter((v) => Number(v.price) > 0);
  const stock = (v) => Number(v.inventoryQuantity ?? v.inventory_quantity ?? 0);
  const inStock = priced.filter((v) => stock(v) > 0);
  const price = inStock.length
    ? Math.min(...inStock.map((v) => Number(v.price)))
    : priced.length
      ? Math.min(...priced.map((v) => Number(v.price)))
      : 0;
  const found = [...(p.images || []).map((i) => (typeof i === "string" ? i : i?.url))].find(liveImage);
  const image = found ? publicImage(found) : found;

  const plain = stripHtml(p.description);
  const title = productSeoTitle(p);
  const description = p.metaDescription || clip(plain || `Shop ${p.title} at GoSkinly.`, 155);

  // Same trail the product page draws (src/lib/product-breadcrumb.ts).
  const trail = [{ name: "Home", url: `${SITE}/` }];
  const cat = p.productCategory;
  if (cat) {
    trail.push({
      name: categoryNames[cat] || CATEGORY_FALLBACK[cat] || titleCase(cat),
      url: `${SITE}/products?productType=${encodeURIComponent(cat)}`,
    });
    if (cat === "skin" && p.gadgetCategory && p.gadgetCategory !== "accessory") {
      trail.push({
        name: titleCase(p.gadgetCategory),
        url: `${SITE}/products?productType=skin&gadget=${encodeURIComponent(p.gadgetCategory)}`,
      });
    }
  } else {
    trail.push({ name: "Shop", url: `${SITE}/products` });
  }
  trail.push({ name: p.title, url });

  const product = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    description: p.metaDescription || clip(plain, 500) || description,
    ...(image ? { image } : {}),
    ...(variants[0]?.sku ? { sku: variants[0].sku } : {}),
    brand: { "@type": "Brand", name: "GoSkinly" },
    ...(productMaterial(p) ? { material: productMaterial(p) } : {}),
    ...ratingFor(reviews),
    offers: {
      "@type": "Offer",
      price,
      priceCurrency: "INR",
      availability: inStock.length ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      url,
      seller: { "@type": "Organization", name: "GoSkinly" },
      ...offerShippingAndReturns(price, shipping),
    },
  };

  // Only when the photo the app will show first is this one: it shows
  // images[0] as stored, live or not.
  const first = (p.images || [])[0];
  // The shell draws the exact URL the app will (the stored one), so the picture downloads once.
  const photo = found && (typeof first === "string" ? first : first?.url) === found ? productPhoto(found) : null;
  const isSkin = p.productCategory ? p.productCategory === "skin" : Boolean(p.finishType || p.finishTypeId);

  // The listing itself, for the app's first render (firebase-hooks seededProduct):
  // a page that waits on Firestore says "not found" when Firestore is out of reach.
  const { originalImages: _o, ...seedProduct } = p;
  return {
    route: `/products/${p.slug}`,
    seed: { slug: p.slug, product: { ...seedProduct, variants } },
    title,
    description,
    canonical: url,
    ogType: "product",
    ...(photo ? { photoShell: { photo, isSkin } } : {}),
    image,
    extraMeta: [
      ["product:price:amount", String(price)],
      ["product:price:currency", "INR"],
      ...(inStock.length ? [["product:availability", "in stock"]] : []),
    ],
    jsonLd: [product, breadcrumbLd(trail)],
    lastmod: p.updatedAt || p._creationTime,
    images: (p.images || []).map((i) => (typeof i === "string" ? i : i?.url)).filter(liveImage).slice(0, 5).map(publicImage),
    title_: p.title,
    priority: "0.8",
    body:
      crumbLinks(trail) +
      `<h1>${esc(p.title)}</h1>` +
      (price ? `<p>Price: ₹${price}</p>` : "") +
      (plain ? `<p>${esc(clip(plain, 1200))}</p>` : "") +
      /*
       * "Also cut for…" is the honest headline as well as the useful one: one
       * design really is sold for every device it fits, and saying so links a
       * product to the pages that rank for those devices. This is the biggest
       * link surface the site has — 1,717 designs times the models each fits —
       * and none of it existed.
       */
      (links.fits?.length
        ? `<h2>Also cut for</h2><ul>${links.fits
            .map((f) => `<li><a href="${SITE}/${esc(f.slug)}">${esc(f.title)}</a></li>`)
            .join("")}</ul>`
        : "") +
      (links.similar?.length
        ? `<h2>More designs like this</h2><ul>${links.similar
            .map((q) => `<li><a href="${SITE}/products/${esc(q.slug)}">${esc(q.title)}</a></li>`)
            .join("")}</ul>`
        : ""),
  };
}

/**
 * Every theme and finish page, with what sits behind it.
 *
 * 58 of these could be reached from nowhere. A brand page links down to its
 * models and across to its own gadgets, and a product page links back to the
 * pages that sell it — but nothing in the site listed a theme, so /abstract-
 * skins with its 870 designs, /minimalist-skins with 409 and /blue-skins with
 * 330 were reachable only from the sitemap. This is the list that fixes that,
 * used twice: as a hub on /skins, and as the row of themes on every page that
 * is about one gadget.
 */
function themeIndex(seoDocs, seoInfo) {
  const rows = [];
  for (const doc of seoDocs) {
    const info = seoInfo.get(doc.slug);
    if (!info || info.empty || !info.total) continue;
    const t = info.target || {};
    const isTheme =
      t.kind === "theme" || t.kind === "finish" ||
      (t.kind === "keyword" && ((t.collections || []).length || (t.titleWords || []).length));
    if (!isTheme) continue;
    rows.push({
      slug: doc.slug,
      name: tidyHeading(doc.h1Heading || doc.metaTitle || titleCase(doc.slug)),
      gadget: t.gadget || null,
      total: info.total,
      // What the page shows, so three URLs of one page can be spotted.
      sig: (info.products || []).slice(0, 8).map((x) => x._id).join(","),
    });
  }

  /*
   * One link per page, not one per URL.
   *
   * /abstract-skins, /patterned-geometric-skins and /abstract-patterns-skins
   * are the Abstract collection three times over — same 870 designs, same
   * products, three slugs. Linking all three from the hub would hand Google
   * three copies of one page with a link each, which is the opposite of the
   * point. The shortest slug wins, being the one closest to what somebody
   * types; the others stay live and unlinked until they are merged properly.
   */
  const best = new Map();
  for (const r of rows) {
    const key = r.sig || r.slug;
    const seen = best.get(key);
    if (!seen || r.slug.length < seen.slug.length) best.set(key, r);
  }
  // Biggest first: the page with 870 designs behind it is the one worth
  // finding, and a list nobody scrolls should put it at the top.
  return [...best.values()].sort((a, b) => b.total - a.total);
}

/**
 * "Matte Phone Skins Skins & Wraps" → "Matte Phone Skins".
 *
 * The headings were generated from collection names that already ended in
 * "Skins", the same way the slugs were, and these are the pages that predate
 * the fix. The stored heading is left alone; only the link text is tidied.
 */
const tidyHeading = (raw) =>
  String(raw || "")
    .replace(/\s*&\s*wraps?\s*$/i, "")
    .replace(/\b(skins?)\b(\s+\1\b)+/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();

const themeLinks = (rows) =>
  rows
    .map((r) => `<li><a href="${SITE}/${esc(r.slug)}">${esc(r.name)}</a> <span>(${r.total} designs)</span></li>`)
    .join("");

function seoPage(s, info, knownPaths, themes = []) {
  const url = `${SITE}/${s.slug}`;
  const h1 = s.h1Heading || s.metaTitle || titleCase(s.slug);
  const trail = [
    { name: "Home", url: SITE },
    { name: h1, url },
  ];
  const faqs = Array.isArray(s.faqs) ? s.faqs.filter((f) => f?.question && f?.answer) : [];
  const jsonLdList = [
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: h1,
      // The live description (counts, finishes, today's lowest price) the
      // build writes from the catalogue; the stored one is only a fallback.
      description: info?.description || s.metaDescription,
      url,
      provider: { "@type": "Organization", name: "GoSkinly", url: SITE },
    },
    breadcrumbLd(trail),
  ];
  if (faqs.length) {
    jsonLdList.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({
        "@type": "Question",
        name: f.question,
        acceptedAnswer: { "@type": "Answer", text: f.answer },
      })),
    });
  }
  /*
   * A page that matches everything matched nothing.
   *
   * "plaid tartan" is not a brand, a gadget, a finish or a collection this
   * catalogue knows, so the target resolved to a bare keyword and the filters
   * had nothing to filter on — leaving a page that lists all 1,654 designs.
   * Several such pages carry identical content under different URLs, which is
   * the duplicate-content case Google penalises rather than ignores.
   *
   * The page stays for people who reach it; it simply stops asking to be
   * ranked. Giving it a real meaning is a job for the admin: add the model to
   * Supported Models, or name the collection the page is about.
   */
  const t = info?.target || {};
  const unresolved =
    t.kind === "keyword" && !t.brand && !t.gadget && !t.finish
    && !(t.collections || []).length && !(t.titleWords || []).length;
  /*
   * A model we do not carry, under a brand we do.
   *
   * The page still fills with that brand's products, which is right for the
   * person who landed on it — but 7 Samsung pages named after 7 models we do
   * not list all show the same 362 designs, so to Google they are one page
   * under seven URLs. It asks to be ranked again by itself: the day the model
   * is added to Supported Models the target resolves to `model`, and this
   * flag clears on the next build.
   */
  const unlisted = t.kind === "unlisted";

  const text = stripHtml(s.contentHTML);
  // The same copy, with its headings, lists and internal links intact.
  const richText = clipHtml(safeHtml(s.contentHTML, knownPaths), 12000);
  const empty = info && info.total === 0;
  /*
   * This phone's own pictures, where we have them.
   *
   * A model page whose device has mockups still told Google og-default.jpg and
   * carried no <img> at all, so the result showed whatever product photos the
   * crawler picked: generic phones, not the Nothing Phone 4a Pro the page is
   * about (9 Nov 2026). The build already matched each design to its mockup;
   * the first ones now become og:image, the CollectionPage image, image
   * sitemap entries and real <img> tags in the summary (lazy, so a browser
   * that hides the summary never fetches them).
   */
  const deviceName = t.kind === "model" ? `${t.brand} ${t.model}` : "";
  const mockupImages = t.kind === "model"
    ? [...new Set((info?.products || []).map((p) => p.mockupUrl).filter(liveImage).map(publicImage))]
    : [];
  if (mockupImages.length) jsonLdList[0].image = mockupImages.slice(0, 6);
  if (info?.buyBox?.schema) jsonLdList.push(info.buyBox.schema);
  const productLinks = (info?.products || [])
    .slice(0, 24)
    .map((p) => {
      const img = p.mockupUrl && liveImage(p.mockupUrl)
        ? `<img src="${esc(publicImage(p.mockupUrl))}" alt="${esc(`${deviceName} skin: ${p.title}`)}" loading="lazy" width="400" height="400" /> `
        : "";
      return `<li><a href="${SITE}/products/${esc(p.slug)}">${img}${esc(p.title)}</a></li>`;
    })
    .join("");
  /*
   * The models this page covers, as links.
   *
   * `info.models` has been computed all along — each one already carries the
   * href of its own landing page where it has one — and it was going only to
   * the client-side page. In the prerendered HTML these are what join 265
   * landing pages into a graph instead of leaving them 265 islands that only
   * the sitemap knows about. A page that links to its siblings passes them
   * weight; a page that links to nothing passes nothing.
   */
  /*
   * The hub row: this brand's own gadget pages, before the model list.
   *
   * Only the ones that have a page of their own — a link to a query string is
   * a link Google will not follow anywhere useful, and the hub is here to pass
   * weight down the brand's own chain.
   */
  const gadgetLinks = (info?.brandGadgets || [])
    .filter((g) => g.slug)
    .map((g) => `<li><a href="${SITE}/${esc(g.slug)}">${esc(brandGadgetLabel(info.target?.brand, g.gadget, true))} skins</a> <span>(${g.count} models)</span></li>`)
    .join("");

  const modelLinks = (info?.models || [])
    .filter((m) => m.href && m.href.startsWith("/") && !m.href.startsWith("/products?"))
    .map((m) => `<li><a href="${SITE}${esc(m.href)}">${esc(`${m.brand} ${m.model}`)} skins</a></li>`)
    .join("");

  /*
   * The styles somebody on this page can actually buy for this gadget.
   *
   * A Vivo phone page and an abstract phone page are about the same designs
   * from two directions, and nothing joined them: a shopper who wanted a
   * pattern rather than a brand had to go back to the shop and start again,
   * and Google saw two topics where there is one. Themes cut to this page's
   * gadget come first — "Abstract phone skins" beats "Abstract skins" for
   * somebody holding a phone — and the broad ones fill the rest.
   *
   * Never on a theme page itself: a list of themes on a theme page is a ring
   * of pages linking to each other, which is a pattern rather than a help.
   */
  const ownGadget = info?.target?.gadget;
  const isThemePage = ["theme", "finish"].includes(info?.target?.kind);
  const themeRow = isThemePage || !themes.length
    ? []
    : [
        ...themes.filter((t) => ownGadget && t.gadget === ownGadget),
        ...themes.filter((t) => !t.gadget),
      ].filter((t) => t.slug !== s.slug).slice(0, 12);
  return {
    route: `/${s.slug}`,
    lcpPhoto: info?.buyBox ? buyBoxPhoto(info.buyBox.designs?.[0]?.mockupUrl) : null,
    // The app shows the buy box under its H1 only when the page has one (seo-sections.tsx).
    ...(() => {
      const photo = info?.buyBox && s.h1Heading && info.target?.kind === "model" && info.target.brand && info.target.model ? buyBoxPhoto(info.buyBox.designs?.[0]?.mockupUrl) : null;
      return photo ? { modelShell: { h1: s.h1Heading, intro: s.metaDescription || info.description || "", photo } } : {};
    })(),
    // The page's own data, asked for with the HTML instead of after the bundle.
    dataPreload: info ? `/seo-data/${encodeURIComponent(s.slug)}.json` : null,
    seed: {
      slug: s.slug,
      // The stored page as the app would read it, minus bookkeeping it never
      // draws. Timestamps are plain numbers here, as they are everywhere else
      // the app reads this collection. The rewrite's backup of the old copy
      // stays out too: it still quotes old prices, and it would ship twice
      // the words in every page for nobody to read.
      page: Object.fromEntries(Object.entries(s).filter(([k]) =>
        !["generationLog", "aiPrompt", "rawResponse", "embedding", "previousContentHTML", "previousFaqs",
          "qualityIssues", "rewriteIssues", "rewriteTriedAt"].includes(k)).concat(info?.buyBox ? [["_buyBox", true]] : [])
        .concat(!info?.buyBox && info?.heroPhone ? [["_heroPhone", info.heroPhone]] : [])),
    },
    title: info?.title || s.metaTitle || `${h1} | GoSkinly`,
    description: info?.description || s.metaDescription || clip(text, 155),
    // Nothing to sell here right now: keep the page for people, not for search.
    robots: empty || unresolved || unlisted ? "noindex, follow" : undefined,
    empty: empty || unresolved || unlisted,
    canonical: url,
    image: mockupImages[0] || (liveImage(s.heroImageUrl) ? s.heroImageUrl : undefined),
    images: mockupImages.slice(0, 3),
    jsonLd: jsonLdList,
    lastmod: s.updatedAt,
    priority: s.pageType === "device" || s.pageType === "brand" ? "0.8" : "0.7",
    body:
      crumbLinks(trail) +
      `<h1>${esc(h1)}</h1>` +
      // The buy box's facts in words, matching the ProductGroup above.
      (info?.buyBox
        ? `<p>${esc(info.buyBox.name)}: ${info.buyBox.tabs[0].count} designs in stock for this phone` +
          (info.buyBox.tabs.length > 1 ? ` (${info.buyBox.tabs.slice(1).map((t) => `${t.count} ${esc(t.label)}`).join(", ")})` : "") +
          `, from ₹${Math.min(...info.buyBox.designs.map((d) => d.price))}` +
          (info.buyBox.rating ? `, rated ${info.buyBox.rating.value} out of 5 from ${info.buyBox.rating.count} review${info.buyBox.rating.count === 1 ? "" : "s"}` : "") +
          `.</p>`
        : "") +
      (richText || (text ? `<p>${esc(clip(text, 3000))}</p>` : "")) +
      (productLinks ? `<ul>${productLinks}</ul>` : "") +
      (gadgetLinks ? `<h2>More from ${esc(info?.target?.brand || "this brand")}</h2><ul>${gadgetLinks}</ul>` : "") +
      (modelLinks ? `<h2>Skins for other ${esc(info?.target?.brand || "")} models</h2><ul>${modelLinks}</ul>`.replace("other  models", "other models") : "") +
      (themeRow.length ? `<h2>Browse by style</h2><ul>${themeLinks(themeRow)}</ul>` : "") +
      faqs.map((f) => `<h3>${esc(f.question)}</h3><p>${esc(f.answer)}</p>`).join(""),
  };
}

// ─── sitemaps and .htaccess ───────────────────────────────────────────────────

const isoDate = (t) => {
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : undefined;
};

function urlset(pages, withImages) {
  const rows = pages.map((p) => {
    const lm = isoDate(p.lastmod);
    const imgs = withImages
      ? (p.images || [])
          .map(
            (u) =>
              `\n    <image:image><image:loc>${esc(u)}</image:loc><image:title>${esc(p.title_ || p.title)}</image:title></image:image>`,
          )
          .join("")
      : "";
    return `  <url>\n    <loc>${esc(p.canonical)}</loc>${lm ? `\n    <lastmod>${lm}</lastmod>` : ""}\n    <priority>${p.priority || "0.5"}</priority>${imgs}\n  </url>`;
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${withImages ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : ""}>\n` +
    rows.join("\n") +
    `\n</urlset>\n`
  );
}

/**
 * How many URLs go in one sitemap file.
 *
 * The spec allows fifty thousand, and one file of 1,717 products with their
 * images came to just under a megabyte — which Cloudflare kept answering with
 * a 525 after fourteen seconds, so Search Console reported "sitemap could not
 * be read" and the product URLs went undiscovered. Nothing was wrong with the
 * file; a megabyte was simply more than the origin would reliably hand over.
 *
 * Five hundred keeps each file around a quarter of a megabyte, and the index
 * already supports as many children as it needs.
 */
const SITEMAP_CHUNK = 500;

async function writeSitemaps(pagesList, productList) {
  const now = new Date().toISOString();
  // Landing pages carry up to three pictures of their own device (seoPage);
  // chunked like products so no file outgrows what the origin hands over.
  const files = [];
  for (let i = 0; i < pagesList.length; i += SITEMAP_CHUNK) {
    const n = Math.floor(i / SITEMAP_CHUNK) + 1;
    files.push([n === 1 ? "sitemap-pages.xml" : `sitemap-pages-${n}.xml`, urlset(pagesList.slice(i, i + SITEMAP_CHUNK), true)]);
  }
  if (!files.length) files.push(["sitemap-pages.xml", urlset([], true)]);
  for (let i = 0; i < productList.length; i += SITEMAP_CHUNK) {
    const part = productList.slice(i, i + SITEMAP_CHUNK);
    const n = Math.floor(i / SITEMAP_CHUNK) + 1;
    // The first file keeps its old name, so the URL Search Console already
    // knows stays valid instead of turning into a 404.
    files.push([n === 1 ? "sitemap-products.xml" : `sitemap-products-${n}.xml`, urlset(part, true)]);
  }
  for (const [name, xml] of files) await fs.writeFile(path.join(DIST, name), xml);
  const index =
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    files.map(([name]) => `  <sitemap>\n    <loc>${SITE}/${name}</loc>\n    <lastmod>${now}</lastmod>\n  </sitemap>`).join("\n") +
    `\n</sitemapindex>\n`;
  await fs.writeFile(path.join(DIST, "sitemap.xml"), index);
}

/*
 * IndexNow: tell Bing, Yandex, Naver and Seznam what changed, tonight.
 *
 * Google does not participate, so this changes nothing there — but the other
 * engines move from "whenever they next crawl a 2,000-URL site" to minutes,
 * for one HTTP request per build. The protocol is a shared secret only in
 * form: ownership is proved by serving the key back at a public URL, which is
 * why the key is written into dist rather than kept out of the repo.
 *
 * Only what actually changed is submitted. Sending all 2,000 URLs every night
 * is what gets a host throttled, and the nightly rebuild exists to refresh
 * data, not to claim every page is new.
 */
const INDEXNOW_KEY = process.env.INDEXNOW_KEY || "05da6902fa7d4e47f5084f259923eb63";
const INDEXNOW_WINDOW_MS = 48 * 60 * 60 * 1000;

async function submitIndexNow(pages) {
  if (process.env.SKIP_INDEXNOW) { log("IndexNow: skipped (SKIP_INDEXNOW)"); return; }
  const cutoff = Date.now() - INDEXNOW_WINDOW_MS;
  const fresh = pages
    .filter((p) => p.canonical && Number(p.lastmod) > cutoff)
    .map((p) => p.canonical);
  // The homepage always goes, so a build that changed only data still tells
  // the engines the site moved.
  const urlList = [...new Set([`${SITE}/`, ...fresh])].slice(0, 10000);
  if (urlList.length <= 1) {
    log("IndexNow: nothing changed in the last 48h");
    return;
  }
  try {
    const res = await fetch("https://api.indexnow.org/IndexNow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: "goskinly.com",
        key: INDEXNOW_KEY,
        keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`,
        urlList,
      }),
    });
    // 200 and 202 both mean accepted; 422 means the key file did not check out.
    log(`IndexNow: submitted ${urlList.length} URLs, HTTP ${res.status}`);
  } catch (err) {
    // A search engine being unreachable is not a reason to fail a deploy.
    log(`IndexNow: submission failed (${err?.message || err})`);
  }
}

/*
 * public/.htaccess ships with a catch-all between these markers, so a build
 * where this script could not run still serves the app everywhere. Once every
 * page is written, the catch-all becomes real routing: prerendered file,
 * then app route, then 404.
 */
const STRICT_ROUTING = `# Prerendered pages: /products/x -> /products/x.html
${`# The last segment of the resolved file must be the last segment of the URL.
# Without this, /magneto-x/anything resolves to magneto-x plus path-info,
# finds magneto-x.html, and rewrites itself in a loop until the server 500s.
RewriteCond %{REQUEST_FILENAME}.html -f
RewriteCond %{REQUEST_FILENAME}#$1 ^.*/([^/]+)#(?:.*/)?\\1$
RewriteRule ^(.+)$ /$1.html [L]`}

# Routes the app renders but that are never prerendered (and are not indexed).
# Read from src/App.tsx at build time (appOnlyRoutes), so a new route can't
# be left answering 404 the way /track, /pay, /review and /c/ once did.
__APP_ONLY_RULE__

# Anything else is not a page. 404.html is the app shell with noindex, so a
# product or SEO page created after this build still renders for people; it
# just is not reported to crawlers as a page until the next build.
RewriteRule ^ - [R=404,L]`;

/**
 * Old entry-bundle names, redirected to this build's.
 *
 * Every deploy renames the hashed bundles and deletes the old ones, while
 * Cloudflare may go on handing out the previous HTML for a few minutes. That
 * page asked for files that were gone, reloaded itself to fetch fresh HTML,
 * and a reload landing mid-deploy failed outright: PageSpeed and GTmetrix
 * both reported a client-side redirect to chrome-error:// on the day of ten
 * deploys. The page only needs its entry script, its stylesheet and the
 * vendor chunks it preloads, so any missing name of those shapes now
 * redirects (302, so no edge keeps the new file under the old name) to the
 * current one. Route chunks are left alone: a tab already running old code
 * must not mix in new modules, and it recovers by reloading as before.
 */
async function staleAssetRules() {
  const files = await fs.readdir(path.join(DIST, "assets"));
  const rules = [];
  for (const f of files) {
    const m = f.match(/^(index|vendor-[a-z]+)-[A-Za-z0-9_-]{8}\.(js|css)$/);
    if (!m) continue;
    const [, prefix, ext] = m;
    const same = files.filter((g) => new RegExp(`^${prefix}-[A-Za-z0-9_-]{8}\\.${ext}$`).test(g));
    if (same.length !== 1) continue; // ambiguous: leave it to the 404
    rules.push(`RewriteRule ^assets/${prefix}-[A-Za-z0-9_-]{8}\\.${ext}$ /assets/${f} [R=302,L]`);
  }
  return rules.join("\n");
}

/**
 * 301s for URLs from the old store that Google still holds (seo/legacy-urls.txt,
 * from Search Console exports): 933 of them sat in "Duplicate without
 * user-selected canonical" and now answer 404.
 *
 * The old shop had one listing per brand per design — "oppo-phone-skins-all-
 * models-denim-jeans-pocket-3d-embossed-finish-l-134" — ending in the design
 * code. Each goes to today's listing of that design (the brand's own listing
 * when there is one, else the phone listing), else to the brand's SEO page,
 * else the shop. Old ?collection= links go to the matching theme page.
 */
const BRAND_HINTS = [
  [/^(apple|iphone)/, /apple iphone/i, "apple-iphone-skins"], [/^samsung/, /samsung galaxy$/i, "samsung-skins"],
  [/^oneplus/, /oneplus/i, "oneplus-skins"], [/^(xiaomi|redmi)/, /xiaomi|redmi/i, "xiaomi-skins"],
  [/^oppo/, /oppo/i, "oppo-skins"], [/^realme/, /realme/i, "realme-skins"], [/^vivo/, /vivo/i, "vivo-skins"],
  [/^poco/, /poco/i, "poco-skins"], [/^motorola/, /motorola/i, "motorola-skins"], [/^google/, /google pixel/i, "google-pixel-skins"],
  [/^asus/, /asus/i, "asus-phone-skins"], [/^cmf/, /nothing/i, "cmf-skins"], [/^nothing/, /nothing/i, "nothing-phone-skins"],
  [/^honor/, /honor/i, "honor-skins"], [/^huawei/, /huawei/i, "huawei-skins"], [/^infinix/, /infinix/i, "infinix-phone-skins"],
  [/^iqoo/, /iqoo/i, "iqoo-phone-skins"], [/^lava/, /lava/i, "lava-phone-skins"], [/^tecno/, /tecno/i, "tecno-phone-skins"],
];
// Slug word -> gadget, and the page that gadget's old URLs fall back to.
const LEGACY_GADGETS = [
  [/charger/, "charger", "/chargers-skins"], [/ipad/, "tablet", "/apple-ipad-skins"], [/\btab\b|-tab-|tablet/, "tablet", "/ipad-tablet-skins"],
  [/macbook/, "laptop", "/apple-macbook-skins"], [/laptop/, "laptop", "/laptop-skins"], [/mac-mini/, "mac-mini", "/mac-mini-skins"],
  [/lens/, "lens", "/camera-lens-skins"], [/camera/, "camera", "/camera-skins"], [/controller/, "controller", "/gaming-console-skins"],
  [/ps5|xbox|console|playstation/, "console", "/gaming-console-skins"], [/drone/, "drone", "/drone-skins"], [/gimbal/, "gimbals", "/dji-gimbal-skins"],
];
async function legacyRedirects(active, variantsByProduct) {
  const text = await fs.readFile(path.resolve("seo", "legacy-urls.txt"), "utf8").catch(() => "");
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!lines.length) return [];
  const exists = (route) => fs.access(path.join(DIST, `${route.replace(/^\//, "")}.html`)).then(() => true, () => false);
  const live = new Set(active.map((p) => p.slug));
  const byCode = new Map();
  for (const p of active) {
    const c = designCode(p, variantsByProduct.get(p._id) || []);
    if (c) byCode.set(c, [...(byCode.get(c) || []), p]);
  }
  // The design's own words: no brand, device, finish or filler.
  const STOP = /^(skin|skins|phone|phones|finish|all|models?|the|for|and|latest|new|matte|embossed|textured|transparent|tranzy|series|clean|apple|iphone|samsung|galaxy|oneplus|xiaomi|redmi|oppo|realme|vivo|poco|motorola|google|pixel|android|zvxtus|mfnoteflip|charger|cover|case|back|mobile|asus|cmf|nothing|honor|huawei|infinix|iqoo|lava|tecno|by|tab|tablet|ipad|laptop|macbook|camera|lens|controller|[a-z]?\d+[a-z]?)$/;
  const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.test(w)));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rules = [];
  for (const line of lines) {
    const url = new URL(line, SITE);
    if (url.pathname === "/products" && url.searchParams.get("collection")) {
      const col = url.searchParams.get("collection").toLowerCase().replace(/[^a-z0-9-]/g, "");
      const special = { "magneto-x": "/magneto-x", "cover-and-case": "/cases-covers" }[col];
      const to = special || (await exists(`/${col}`) ? `/${col}` : await exists(`/${col}-skins`) ? `/${col}-skins` : "/products");
      rules.push(`RewriteCond %{QUERY_STRING} (^|&)collection=${esc(col)}(&|$)\nRewriteRule ^products$ ${SITE}${to}? [R=301,L]`);
      continue;
    }
    const m = /^\/products\/([a-z0-9-]+)$/.exec(url.pathname);
    if (!m || live.has(m[1])) continue;
    const slug = m[1];
    const hint = BRAND_HINTS.find(([re]) => re.test(slug));
    const gadget = LEGACY_GADGETS.find(([re]) => re.test(slug))?.[1] || "phone";
    const cm = /-([a-z])-?(\d{1,4})$/.exec(slug);
    const pool = (cm && byCode.get(`${cm[1].toUpperCase()}-${cm[2]}`)) || [];
    /*
     * Name first, code second. The old store's design codes do not match
     * today's: its "Batman Arkham City … L-59" is today's M-01, and today's
     * L-59 is another design (of 221 old URLs carrying both a name and a
     * code, 52 disagreed). So a URL that names its design goes to the live
     * listing of that name; the code decides only for URLs with no name
     * ("…-3d-embossed-l-184") or when its listing shares the name; a name
     * and a code that disagree go to the brand or gadget page, not a guess.
     */
    const w = words(slug);
    let target = null;
    if (w.size >= 2) {
      let score = 0;
      for (const p of active) {
        if (p.gadgetCategory !== gadget) continue; // same kind of device only
        const pw = words(p.slug);
        const common = [...w].filter((x) => pw.has(x)).length;
        const sc = common / Math.max(w.size, pw.size, 1);
        if (sc > score) { score = sc; target = p; }
      }
      if (score < 0.66) target = null;
    }
    if (!target && pool.length) {
      const pick = pool.find((p) => hint && hint[1].test(String(p.listingKind || "")))
        || pool.find((p) => p.gadgetCategory === gadget) || pool[0];
      const shares = [...w].some((x) => words(pick.slug).has(x));
      if (w.size < 2 || shares) target = pick;
    }
    const page = LEGACY_GADGETS.find(([re]) => re.test(slug))?.[2];
    const to = target ? `/products/${target.slug}`
      : gadget === "phone" && hint && await exists(`/${hint[2]}`) ? `/${hint[2]}`
      : page && await exists(page) ? page
      : gadget === "phone" && await exists("/phone-skins") ? "/phone-skins"
      : "/products";
    rules.push(`RewriteRule ^products/${esc(slug)}$ ${SITE}${to}? [R=301,L]`);
  }
  return rules;
}

async function writeHtaccess(strict, retired = [], legacy = []) {
  const file = path.join(DIST, ".htaccess");
  let src = await fs.readFile(file, "utf8");
  const sa = src.indexOf("# >>> stale assets");
  const se = src.indexOf("# <<< stale assets");
  if (sa !== -1 && se !== -1) {
    const rules = await staleAssetRules();
    src = src.slice(0, sa) +
      `# >>> stale assets (written by scripts/prerender.mjs)\n` +
      (rules
        ? "# Each only when the file asked for is not on disk.\n" +
          rules.split("\n").map((r) => `RewriteCond %{REQUEST_FILENAME} !-f\n${r}`).join("\n") + "\n"
        : "") +
      src.slice(se);
    await fs.writeFile(file, src);
  }
  const start = src.indexOf("# >>> routing");
  const end = src.indexOf("# <<< routing");
  if (start === -1 || end === -1) throw new Error(".htaccess is missing its routing markers");
  if (!strict) return;
  // Retired listings: their old URL moves permanently to the replacement.
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const moves = (retired.length
    ? `# Retired listings -> their replacements\n${retired
        .map((p) => `RewriteRule ^products/${esc(p.slug)}$ ${SITE}${p.redirectTo} [R=301,L]`)
        .join("\n")}\n\n`
    : "") + (legacy.length ? `# Old-store URLs (seo/legacy-urls.txt) -> what replaced them\n${legacy.join("\n")}\n\n` : "");
  const appOnly = await appOnlyRoutes();
  const rule = `RewriteRule ^(${appOnly.exact.join("|")})$ /app.html [L]\nRewriteRule ^(${appOnly.prefix.join("|")})/.+$ /app.html [L]`;
  // The redirects sit after the prerendered-page rule: none of their URLs is a
  // page, and a live page should not walk ~1,600 patterns to be served.
  const out = src.slice(0, start) + `# >>> routing (written by scripts/prerender.mjs)\n${STRICT_ROUTING.replace("__APP_ONLY_RULE__", moves + rule)}\n` + src.slice(end);
  await fs.writeFile(file, out);
  /*
   * With strict routing in place app.html is served only on these app-only
   * routes — cart, checkout, account, pay, review links — none of which is a
   * page for search. They answered 200 with no canonical and no robots tag,
   * and Search Console filed them as "Duplicate without user-selected
   * canonical". Only here, never in the fallback: without strict routing
   * app.html serves every path, and noindex on it would drop the whole site.
   */
  const appFile = path.join(DIST, "app.html");
  const app = await fs.readFile(appFile, "utf8");
  if (!app.includes('name="robots"')) {
    await fs.writeFile(appFile, app.replace("</head>", '<meta name="robots" content="noindex" />\n</head>'));
  }
  log(`app-only routes: ${appOnly.exact.length} exact, prefixes ${appOnly.prefix.join(", ")}`);
}

/**
 * First path segments the React app serves that are never prerendered, read
 * from the <Route path> list in src/App.tsx. Left out: "/" and the pages this
 * script writes (their .html wins first anyway), "/:slug" and "*" (SEO pages
 * and the 404), and /products/:slug — an unknown product must stay a 404,
 * not become the app with a 200.
 */
async function appOnlyRoutes() {
  const app = await fs.readFile(path.resolve("src", "App.tsx"), "utf8");
  const exact = new Set();
  const prefix = new Set(["auth", "admin"]);
  for (const m of app.matchAll(/<Route\s+path="([^"]+)"/g)) {
    const route = m[1];
    if (route === "/" || route === "*" || route.startsWith("/:") || route.startsWith("/products/:")) continue;
    const parts = route.replace(/^\//, "").split("/");
    const i = parts.findIndex((x) => x.startsWith(":") || x === "*");
    // A page this script wrote is served from its .html, never the noindex app shell.
    if (i === -1) { if (!(await fs.access(path.join(DIST, `${parts.join("/")}.html`)).then(() => true, () => false))) exact.add(parts.join("/")); }
    else if (i > 0) prefix.add(parts.slice(0, i).join("/"));
  }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { exact: [...exact].sort().map(esc), prefix: [...prefix].sort().map(esc) };
}

// ─── storefront catalogue ─────────────────────────────────────────────────────

/**
 * /data/catalogue.json: every active product with the fields the listing, tag
 * rows, related rows and search use, and its variants. See src/lib/catalogue.ts.
 */
/** "R-44" from the design upload (design-raw/R-44-….webp) or a variant SKU (R-44-IPH). */
function designCode(p, variants = []) {
  const fromUpload = /\/design-raw\/([A-Z]+-\d+)-/.exec(String(p.designImageUrl || ""))?.[1];
  if (fromUpload) return fromUpload;
  for (const v of variants) {
    const m = /^([A-Z]+-\d+)-[A-Z]/.exec(String(v.sku || ""));
    if (m) return m[1];
  }
  // Older skin listings carry the bare code as their SKU ("L-59").
  if (p.productCategory === "skin") {
    for (const v of variants) {
      const m = /^([A-Z]+-\d+)$/.exec(String(v.sku || "").trim().toUpperCase());
      if (m) return m[1];
    }
  }
  return "";
}

/** "One Plus", "OnePlus", "oneplus-skins" all key to "oneplus". */
const brandKey = (s) => String(s || "").toLowerCase().replace(/-skins$/, "").replace(/[^a-z0-9]+/g, "");

/**
 * The brand logos an admin has put in the homepage's "Explore by Brand"
 * section, keyed by brand, with where each links. Product cards use them as
 * the badge on brand listings, so a logo changed there changes everywhere.
 */
function brandLogos(sections, cards) {
  const ids = new Set(sections.filter((s) => /brand/i.test(String(s.sectionType || s.type || ""))).map((s) => s._id));
  const out = {};
  for (const c of cards) {
    if (!ids.has(c.sectionId) || c.isActive === false) continue;
    const link = String(c.linkUrl || c.link || "");
    const fromPath = /\/([a-z0-9-]+)-skins\/?$/i.exec(link)?.[1];
    const fromQuery = /[?&]brand=([^&]+)/i.exec(link)?.[1];
    const key = brandKey(c.title || fromPath || (fromQuery && decodeURIComponent(fromQuery)) || "");
    if (!key) continue;
    const href = link.replace(/^https?:\/\/(www\.)?goskinly\.com/i, "") || `/${key}-skins`;
    const image = String(c.imageUrl || "");
    out[key] = { href, ...(image && liveImage(image) ? { image } : {}), ...(c.title ? { name: c.title } : {}) };
  }
  return out;
}

// ─── llms.txt ─────────────────────────────────────────────────────────────────

/**
 * /llms.txt: a plain map of the shop for AI assistants (llmstxt.org) — what
 * GoSkinly is, the facts people ask about, and the pages that answer them,
 * each with its own one-line description. Written from the pages this build
 * published, so it never lists a page that doesn't exist.
 */
async function writeLlmsTxt({ statics, categories, seo, seoDocs, seoInfo, stats }) {
  const line = (p) => `- [${String(p.title || p.route).replace(/\s*\|\s*GoSkinly$/, "").replace(/[\[\]]/g, "")}](${SITE}${p.route === "/" ? "" : p.route}): ${clip(stripHtml(p.description || ""), 160)}`;
  const kindOf = new Map(seoDocs.map((d) => [`/${d.slug}`, seoInfo.get(d.slug)?.target?.kind]));
  const live = seo.filter((p) => !p.empty);
  const of = (...kinds) => live.filter((p) => kinds.includes(kindOf.get(p.route)));
  const models = Number(stats?.models) || 0, designs = Number(stats?.designs) || 0;
  const out = [
    "# GoSkinly",
    "",
    `> GoSkinly (goskinly.com, by Mad House Media, Agra, India) prints and precision-cuts vinyl skins for ${models ? `${models.toLocaleString("en-IN")}+` : "thousands of"} device models — phones, laptops, tablets, consoles, cameras, lenses, drones, chargers — in ${designs ? `${designs}+ ` : ""}designs and matte, 3D textured, embossed and transparent finishes. Every skin is cut to order for the exact model, ships across India, and peels off clean.`,
    "",
    "Key facts:",
    "- What a skin is: a thin printed vinyl wrap for the back (and optionally sides) of a device — it changes the look and guards against scratches, not drops.",
    "- Fit: cut for one exact model from its own template, with openings for cameras, ports and buttons.",
    "- Shipping: India only; free from ₹299, otherwise a flat fee; dispatched in 2–3 business days, 4–6 days in transit.",
    "- Claims: a wrong, missing or damaged item is claimed within 48 hours of delivery, with one complete, uncut unboxing video that shows the sealed parcel and its label (name and AWB). Every parcel is packed on camera; a parcel that looks opened or tampered with should be refused at the door. No claim is accepted without the uncut video.",
    "- Payment: online (UPI, cards) and cash on delivery where available.",
    "- Support: WhatsApp +91 97610 11121, email prgoskinly@gmail.com.",
    "",
    "## Shop and guides",
    ...statics.filter((p) => p.route && !/^\/policies/.test(p.route)).map(line),
    ...categories.map(line),
    "",
    "## Skins by brand and device type",
    ...of("brand", "gadget", "family").slice(0, 80).map(line),
    "",
    "## Skins by style",
    ...of("theme", "finish").slice(0, 50).map(line),
    "",
    "## Popular device models",
    ...of("model").slice(0, 80).map(line),
    "",
    "## Policies",
    ...statics.filter((p) => /^\/policies/.test(p.route || "")).map(line),
    "",
    `Full product list: ${SITE}/sitemap.xml`,
    "",
  ];
  await fs.writeFile(path.join(DIST, "llms.txt"), out.join("\n"));
  log(`llms.txt: ${out.filter((l) => l.startsWith("- [")).length} links`);
}

// ─── Google Merchant Center feed ──────────────────────────────────────────────

/**
 * /merchant-feed.xml: every sellable listing in Google's product-feed format,
 * for free listings in the Shopping tab and image results.
 *
 * Price and availability are worked out exactly as the product page's Product
 * schema does (cheapest in-stock variant, else cheapest priced one), because
 * Merchant Center compares the feed with the page and disapproves items that
 * disagree. Listings without a live picture or a price are left out; Google
 * rejects those anyway. Shipping (free from ₹299) is set in the Merchant
 * Center account, not here.
 */
/** "matte", "3D textured"… from the listing's finish or title, for the feed's material line. */
function finishName(p) {
  const t = `${p.finishType || ""} ${p.title || ""}`.toLowerCase();
  if (/tranzy|transparent/.test(t)) return "transparent";
  if (/3d|textured/.test(t)) return "3D textured";
  if (/emboss/.test(t)) return "embossed";
  if (/leather/.test(t)) return "leather-texture";
  if (/matte/.test(t)) return "matte";
  return "";
}

/*
 * Google product taxonomy, by what the listing is — not the device it fits.
 * Skins were filed as "Mobile Phone Accessories" (Google then read them as
 * Cell Phone Cases and asked for case details), and laptop and tablet skins
 * as "Laptops" / "Tablet Computers" — the device itself. A skin is a decal
 * for an electronic device, whatever the device.
 */
const GOOGLE_CATEGORY = {
  skin: "Electronics > Electronics Accessories > Electronics Films & Shields > Electronics Stickers & Decals",
  glass: "Electronics > Electronics Accessories > Electronics Films & Shields > Screen Protectors",
  "case-cover": "Electronics > Communications > Telephony > Mobile Phone Accessories > Mobile Phone Cases",
};
async function writeMerchantFeed(active, variantsByProduct) {
  const x = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const stock = (v) => Number(v.inventoryQuantity ?? v.inventory_quantity ?? 0);
  const items = [];
  for (const p of active) {
    const variants = variantsByProduct.get(p._id) || [];
    const priced = variants.filter((v) => Number(v.price) > 0);
    if (!priced.length) continue;
    const inStock = priced.filter((v) => stock(v) > 0);
    const price = Math.min(...(inStock.length ? inStock : priced).map((v) => Number(v.price)));
    const images = (p.images || []).map((i) => (typeof i === "string" ? i : i?.url)).filter(liveImage).map((u) => publicImage(u).replace(/ /g, "%20"));
    if (!images.length) continue;
    const title = productSeoTitle(p).replace(/\s*\|\s*GoSkinly$/, "");
    const material = productMaterial(p);
    // The material stated in the text as well as g:material: Merchant Center
    // reads the description for it ("Add to description: Material").
    const facts = material === "Vinyl"
      ? ` Material: ${[finishName(p), "vinyl"].filter(Boolean).join(" ")} skin, printed and precision-cut for your exact ${p.gadgetCategory && p.gadgetCategory !== "accessory" ? p.gadgetCategory : "device"}; peels off clean.`
      : material ? ` Material: ${material.toLowerCase()}.` : "";
    const desc = clip((stripHtml(p.description) || stripHtml(p.metaDescription) || `${title}, printed and cut for your exact device.`) + facts, 4900);
    const cat = p.productCategory || (p.finishType || p.finishTypeId ? "skin" : "");
    const type = [cat === "skin" ? "Skins" : titleCase(cat || "Accessories"), p.gadgetCategory && titleCase(p.gadgetCategory)].filter(Boolean).join(" > ");
    const gcat = GOOGLE_CATEGORY[cat] || null;
    items.push(
      `<item>` +
      `<g:id>${x(p._id)}</g:id>` +
      `<g:title>${x(title.slice(0, 150))}</g:title>` +
      `<g:description>${x(desc)}</g:description>` +
      `<g:link>${x(`${SITE}/products/${p.slug}`)}</g:link>` +
      `<g:image_link>${x(images[0])}</g:image_link>` +
      images.slice(1, 10).map((u) => `<g:additional_image_link>${x(u)}</g:additional_image_link>`).join("") +
      `<g:availability>${inStock.length ? "in_stock" : "out_of_stock"}</g:availability>` +
      `<g:price>${price.toFixed(2)} INR</g:price>` +
      `<g:brand>GoSkinly</g:brand>` +
      `<g:condition>new</g:condition>` +
      `<g:identifier_exists>no</g:identifier_exists>` +
      (gcat ? `<g:google_product_category>${x(gcat)}</g:google_product_category>` : "") +
      (material ? `<g:material>${x(material)}</g:material>` : "") +
      (type ? `<g:product_type>${x(type)}</g:product_type>` : "") +
      `</item>`
    );
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>` +
    `<title>GoSkinly</title><link>${SITE}</link><description>GoSkinly product feed</description>\n` +
    items.join("\n") + `\n</channel></rss>\n`;
  await fs.writeFile(path.join(DIST, "merchant-feed.xml"), xml);
  return items.length;
}

// ─── homepage rows ────────────────────────────────────────────────────────────

/*
 * The homepage's product rows, built here from the whole catalogue.
 *
 * They were hand-kept tags: "bestseller" on eight products (mostly cases and
 * glass), "New Arrivals" wired to the laptop tag, and Most Trendy showing 28
 * Mac mini skins in a row. Every row now follows three rules so a shopper
 * sees the breadth of the shop: one listing per design, no more than two of
 * one gadget running, and in stock with a picture.
 *
 * - bestsellers: settings/homeRankings (confirmed orders, 60 days; written by
 *   functions/src/homeRankings.ts), topped up from the "bestseller" tag.
 * - newDrops: the newest designs.
 * - vibes: a handful of style pages (Anime, Gaming, Cars…), each its own row.
 * - sets: designs made for three or more gadgets — the matching-set row.
 */
const VIBES = [
  ["anime-skins", "Anime"], ["gaming-skins", "Gaming"], ["superhero-skins", "Superheroes"], ["car-skins", "Cars"],
  ["god-religious-skins", "Spiritual"], ["quotes-typography-skins", "Quotes"], ["space-cosmic-skins", "Space"],
  ["camouflage-skins", "Camo"], ["marble-texture-skins", "Marble"], ["minimal-skins", "Minimal"],
  ["abstract-skins", "Abstract"], ["transparent-skins", "Tranzy"],
];
const SET_GADGETS = ["phone", "laptop", "charger", "tablet", "controller", "console", "mac-mini"];

function homeRows(active, variantsByProduct, seoInfo, themes, rankings) {
  const stock = (v) => Number(v.inventoryQuantity ?? v.inventory_quantity ?? 0);
  const sellable = (p) =>
    (variantsByProduct.get(p._id) || []).some((v) => Number(v.price) > 0 && stock(v) > 0) &&
    (p.images || []).some((i) => liveImage(typeof i === "string" ? i : i?.url));
  const pool = active.filter(sellable);
  const byId = new Map(pool.map((p) => [p._id, p]));
  const dkey = (p) => designCode(p, variantsByProduct.get(p._id)) || p._id;
  const isAccessory = (p) => p.productCategory !== "skin";
  // For a design with a listing per brand, the one that fits every phone.
  const generic = (p) => !(p.modelBrands || []).length;

  function onePerDesign(list) {
    const out = new Map();
    for (const p of list) {
      const k = dkey(p);
      const cur = out.get(k);
      if (!cur) out.set(k, p);
      else if (generic(p) && !generic(cur) && cur.productCategory === p.productCategory && cur.gadgetCategory === p.gadgetCategory) out.set(k, p);
    }
    return [...out.values()];
  }
  /*
   * Variety within a row: phones up to half of it (most shoppers are here for
   * one), any other gadget at most two, accessories at most a quarter — then
   * laid out so no two of the same non-phone gadget sit side by side.
   */
  function mix(list, n) {
    const cap = (p) => (isAccessory(p) ? "accessory" : p.gadgetCategory || "other");
    const limit = (k) => (k === "phone" ? Math.ceil(n / 2) : k === "accessory" ? Math.ceil(n / 4) : 2);
    const count = new Map();
    const chosen = [];
    for (const p of list) {
      if (chosen.length >= n) break;
      const k = cap(p);
      if ((count.get(k) || 0) >= limit(k)) continue;
      count.set(k, (count.get(k) || 0) + 1);
      chosen.push(p);
    }
    // Short of n (a style made mostly for phones), top up past the caps — but
    // never past the accessory share.
    for (const p of list) {
      if (chosen.length >= n) break;
      if (chosen.includes(p) || (cap(p) === "accessory" && (count.get("accessory") || 0) >= limit("accessory"))) continue;
      chosen.push(p);
    }
    // Arrange: alternate phones with everything else, keeping each group's order.
    const phones = chosen.filter((p) => cap(p) === "phone");
    const others = chosen.filter((p) => cap(p) !== "phone");
    const out = [];
    while (phones.length || others.length) {
      if (phones.length) out.push(phones.shift());
      if (others.length) {
        const last = out[out.length - 1];
        let i = others.findIndex((p) => !last || cap(p) !== cap(last));
        if (i < 0) i = 0;
        out.push(others.splice(i, 1)[0]);
      }
    }
    return out;
  }

  const ranked = (rankings?.bestsellers || []).map((r) => byId.get(r.productId)).filter(Boolean);
  const tagged = pool.filter((p) => (Array.isArray(p.tags) ? p.tags : String(p.tags || "").split(",")).map((t) => String(t).trim()).includes("bestseller"));
  const newest = pool.filter((p) => p.productCategory === "skin").sort((a, b) => Number(b._creationTime || b.createdAt || 0) - Number(a._creationTime || a.createdAt || 0));
  const bestsellers = mix(onePerDesign([...ranked, ...tagged, ...newest.slice(0, 40)]), 16);
  const newDrops = mix(onePerDesign(newest.filter((p) => !bestsellers.slice(0, 6).includes(p))), 16);

  /*
   * New arrivals (owner, 22 Dec 2026): every skin design listed in the last
   * ARRIVAL_DAYS days, newest first, one card each: the iPhone listing, whose
   * photo the owner wants shown (its page sends other brands to their own
   * listing), else the one that fits every phone. 3D and Matte take turns. Fewer than 4 and the section is hidden.
   */
  const ARRIVAL_DAYS = 45;
  const since = Date.now() - ARRIVAL_DAYS * 864e5;
  const born = (p) => Number(p._creationTime || p.createdAt || 0);
  const fresh = new Map();
  const lead = (p) => (p.listingKind === "Apple iPhone" ? 0 : generic(p) ? 1 : 2);
  for (const p of newest) {
    if (born(p) < since) continue;
    const k = designCode(p, variantsByProduct.get(p._id));
    if (!k) continue;
    const cur = fresh.get(k);
    if (!cur || lead(p) < lead(cur)) fresh.set(k, p);
  }
  const byFinish = new Map();
  for (const p of fresh.values()) byFinish.set(p.finishType, [...(byFinish.get(p.finishType) || []), p]);
  const arrivals = [...byFinish.values()]
    .flatMap((list) => list.map((p, i) => ({ p, at: (i + 0.5) / list.length })))
    .sort((a, b) => a.at - b.at).slice(0, 48).map((x) => x.p);

  const themeSlugs = new Set(themes.map((t) => t.slug));
  const vibes = [];
  for (const [slug, name] of VIBES) {
    const info = seoInfo.get(slug);
    if (!info || (!themeSlugs.has(slug) && !info.total)) continue;
    const items = mix(onePerDesign((info.products || []).map((x) => byId.get(x._id)).filter(Boolean)), 10);
    // A vibe row has to lead with the gadgets people carry: a style page whose
    // sample is all gimbal and lens skins makes a poor first impression.
    const everyday = items.filter((p) => ["phone", "laptop", "tablet"].includes(p.gadgetCategory)).length;
    if (items.length >= 6 && everyday >= 4) vibes.push({ slug, name, ids: items.map((p) => p._id) });
  }

  // Designs made for three or more of the everyday gadgets, best-selling first.
  const sold = new Map((rankings?.bestsellers || []).map((r) => [r.productId, r.qty]));
  const families = new Map();
  for (const p of pool) {
    if (p.productCategory !== "skin" || !SET_GADGETS.includes(p.gadgetCategory)) continue;
    const k = designCode(p, variantsByProduct.get(p._id));
    if (!k) continue;
    const f = families.get(k) || { design: k, byGadget: new Map(), sold: 0 };
    const cur = f.byGadget.get(p.gadgetCategory);
    if (!cur || (generic(p) && !generic(cur))) f.byGadget.set(p.gadgetCategory, p);
    f.sold += sold.get(p._id) || 0;
    families.set(k, f);
  }
  const sets = [...families.values()]
    .filter((f) => f.byGadget.size >= 3 && f.byGadget.has("phone"))
    .sort((a, b) => b.sold - a.sold || b.byGadget.size - a.byGadget.size)
    .slice(0, 8)
    .map((f) => ({
      design: f.design,
      ids: SET_GADGETS.map((g) => f.byGadget.get(g)?._id).filter(Boolean).slice(0, 4),
    }));

  return { bestsellers: bestsellers.map((p) => p._id), newDrops: newDrops.map((p) => p._id), arrivals: arrivals.length >= 4 ? arrivals.map((p) => p._id) : [], vibes, sets };
}

async function writeCatalogue(active, variantsByProduct, logos = {}, themes = [], homeTags = [], rows = null) {
  const tagsOf = (t) =>
    (Array.isArray(t) ? t : typeof t === "string" ? t.split(",") : []).map((x) => String(x).trim()).filter(Boolean);
  const products = active.map((p) => ({
    _id: p._id,
    slug: p.slug,
    title: p.title || "",
    status: p.status,
    productCategory: p.productCategory,
    gadgetCategory: p.gadgetCategory,
    gadgetTypeId: p.gadgetTypeId,
    finishType: p.finishType,
    ...(Array.isArray(p.modelBrands) && p.modelBrands.length ? { modelBrands: p.modelBrands } : {}),
    // Which kind of listing (MacBook, Laptop, Android Phone…): the model picker
    // sends a brand to its own listing of the same design (src/lib/listing-siblings.ts).
    ...(p.listingKind ? { listingKind: p.listingKind } : {}),
    ...(Array.isArray(p.modelBrandsExclude) && p.modelBrandsExclude.length ? { modelBrandsExclude: p.modelBrandsExclude } : {}),
    finishTypeId: p.finishTypeId,
    // The design this listing prints — R-44 on the iPhone, the laptop and the
    // charger alike — so a product page can offer the same design for the
    // buyer's other devices ("Complete Your Setup").
    ...(designCode(p, variantsByProduct.get(p._id)) ? { design: designCode(p, variantsByProduct.get(p._id)) } : {}),
    tags: tagsOf(p.tags),
    // One image — cards show the first — and never a dead Cloudinary link.
    images: (p.images || [])
      .map((i) => (typeof i === "string" ? { url: i } : i))
      .filter((i) => i && liveImage(i.url))
      .slice(0, 1)
      .map((i) => ({ url: i.url })),
    _creationTime: Number(p._creationTime || p.createdAt || 0),
    variants: (variantsByProduct.get(p._id) || []).map((v) => ({
      _id: v._id,
      title: v.title || "",
      price: Number(v.price) || 0,
      ...(v.compareAtPrice ? { compareAtPrice: Number(v.compareAtPrice) } : {}),
      ...(v.sku ? { sku: v.sku } : {}),
      inventoryQuantity: Number(v.inventoryQuantity ?? v.inventory_quantity ?? 0),
    })),
  }));
  /*
   * /data/home.json: just the products the homepage's tag rows can show (Top
   * Picks, Most Trendy), in catalogue order, with the same fields. Those rows
   * used to wait for the whole catalogue — 340 KB, 2.8 s on a throttled
   * phone — to pick a dozen cards; this file is a few KB. Written before the
   * tags below are turned into indexes, and with the same builtAt, so the
   * storefront's "changed since the build" check means the same for both.
   */
  const builtAt = Date.now();
  const wanted = new Set(homeTags);
  const perTag = new Map();
  // Everything the homepage rows name, whether or not it carries a row's tag.
  const rowIds = new Set(rows ? [...rows.bestsellers, ...rows.newDrops, ...rows.arrivals, ...rows.vibes.flatMap((v) => v.ids), ...rows.sets.flatMap((x) => x.ids)] : []);
  const homeProducts = products.filter((p) => {
    // The first N of a row are always within the first N of each of their
    // tags, so a cap above any row's size (maxProducts + 4 spare) loses nothing.
    const hit = p.tags.filter((t) => wanted.has(t) && (perTag.get(t) || 0) < 60);
    hit.forEach((t) => perTag.set(t, (perTag.get(t) || 0) + 1));
    // With the built rows, the tag rows are gone: home.json holds only what the rows show.
    return rows ? rowIds.has(p._id) : hit.length > 0;
  }).map((p) => {
    if (!rows) return p;
    // Only in the new rows: a card needs one price, not a case's thirty models.
    const inStock = p.variants.filter((v) => v.price > 0 && v.inventoryQuantity > 0);
    const cheapest = (inStock.length ? inStock : p.variants).slice().sort((a, b) => a.price - b.price)[0];
    return { ...p, tags: [], variants: cheapest ? [cheapest] : [] };
  });
  await fs.mkdir(path.join(DIST, "data"), { recursive: true });
  // No tags when the rows are built, so a tag query falls through to the catalogue.
  await fs.writeFile(path.join(DIST, "data", "home.json"), JSON.stringify({ builtAt, tags: rows ? [] : [...wanted], products: homeProducts, ...(rows ? { rows } : {}) }));

  // Tags repeat across hundreds of products; store each once and refer to it
  // by index. src/lib/catalogue.ts expands them again on load.
  const tagIndex = new Map();
  const tagList = [];
  for (const p of products) {
    p.tags = p.tags.map((t) => {
      if (!tagIndex.has(t)) { tagIndex.set(t, tagList.length); tagList.push(t); }
      return tagIndex.get(t);
    });
  }
  await fs.mkdir(path.join(DIST, "data"), { recursive: true });
  /*
   * Every style page, biggest first.
   *
   * Kept here rather than hard-coded in a component so nothing can outlive
   * the pages it links to. The footer takes the first six — a footer is a few
   * well-chosen links on every page, not a directory — and /skins shows them
   * all, which is the page a reader lands on when the footer says "All
   * styles".
   */
  const themeRows = themes.map((t) => ({ slug: t.slug, name: t.name, total: t.total, gadget: t.gadget || null }));
  const body = JSON.stringify({ builtAt, tagList, products, brandLogos: logos, themes: themeRows });
  await fs.writeFile(path.join(DIST, "data", "catalogue.json"), body);
  return body.length;
}

/**
 * /data/models.json: every active supported model, for the storefront's model
 * search and pickers (each of which read all ~3,500 documents per use).
 */
async function writeModels(models) {
  // Grouped by brand, one [name, category, created-seconds] row per model; no
  // document ids, which were most of the file and which nothing here needs.
  const brands = {};
  let count = 0;
  for (const m of models) {
    if (m.isActive === false || !m.brandName || !m.modelName) continue;
    (brands[m.brandName] ||= []).push([
      m.modelName,
      m.category || "",
      Math.floor(Number(m._creationTime || m.createdAt || 0) / 1000),
    ]);
    count++;
  }
  await fs.mkdir(path.join(DIST, "data"), { recursive: true });
  const body = JSON.stringify({ builtAt: Date.now(), brands });
  await fs.writeFile(path.join(DIST, "data", "models.json"), body);
  return { count, bytes: body.length };
}

// ─── category listings ────────────────────────────────────────────────────────

function categoryPages(products, variantsByProduct, themes = []) {
  const stock = (v) => Number(v.inventoryQuantity ?? v.inventory_quantity ?? 0);
  return Object.entries(CATEGORY_PAGES).map(([category, meta]) => {
    const rows = products
      .filter((p) => p.productCategory === category)
      .map((p) => {
        const vs = (variantsByProduct.get(p._id) || []).filter((v) => Number(v.price) > 0);
        return { p, vs, inStock: vs.some((v) => stock(v) > 0) };
      })
      .filter((r) => r.vs.length)
      .sort((a, b) => Number(b.inStock) - Number(a.inStock) || Number(b.p._creationTime || 0) - Number(a.p._creationTime || 0));
    const links = rows
      .slice(0, 60)
      .map(({ p }) => `<li><a href="${SITE}/products/${esc(p.slug)}">${esc(p.title)}</a></li>`)
      .join("");
    const url = `${SITE}${meta.path}`;
    return {
      route: meta.path,
      title: meta.title,
      description: meta.description,
      canonical: url,
      priority: "0.9",
      empty: rows.length === 0,
      robots: rows.length === 0 ? "noindex, follow" : undefined,
      jsonLd: [
        {
          "@context": "https://schema.org",
          "@type": "CollectionPage",
          name: meta.heading,
          description: meta.description,
          url,
          provider: { "@type": "Organization", name: "GoSkinly", url: SITE },
        },
        breadcrumbLd([
          { name: "Home", url: `${SITE}/` },
          { name: meta.heading, url },
        ]),
      ],
      body:
        `<h1>${esc(meta.heading)}</h1><p>${esc(meta.description)}</p>` +
        (links ? `<ul>${links}</ul>` : "") +
        /*
         * The theme hub, and the only page that has one.
         *
         * Skins are what the themes are about, so this is where the list
         * belongs — and one good inbound link is what an orphan needs, not
         * the same block repeated on three hundred pages, which is the
         * boilerplate Google discounts. The whole list, uncapped: fifty-odd
         * links on the page that exists to list them is a directory, not a
         * wall.
         */
        (category === "skin" && themes.length
          ? `<h2>Skins by style</h2><ul>${themeLinks(themes)}</ul>`
          : ""),
    };
  });
}

// ─── SEO page data ────────────────────────────────────────────────────────────

/**
 * What each SEO page shows: its device or theme, the products that belong on
 * it (with that device's mockups on model pages), and its title. Written to
 * dist/seo-data/<slug>.json, which the page loads instead of reading the whole
 * catalogue from Firestore on every visit.
 */
/*
 * The buy box on a top model's page: pick a design, see it on this phone, add
 * to cart, without leaving the page (src/pages/seo/_components/model-buy-box.tsx).
 *
 * On every model page where at least twelve in-stock designs have a photo on
 * this phone (it began on the 100 that settings/buyBoxModels names). The page stays what it was for search: same URL, H1,
 * copy, FAQ and grid. What it adds is a ProductGroup in its structured data:
 * the designs offered here as variants, each with its real price, stock,
 * shipping and returns, and a rating only from approved reviews of those very
 * designs or of this phone. Built once here and shipped in seo-data, so the
 * page's Helmet renders exactly the object the prerendered HTML carries.
 */
/** Official back photos of phones, "Brand|Model" -> /phones/<file>.webp (public/phones/manifest.json). */
const PHONE_PHOTOS = (() => {
  try { return JSON.parse(readFileSync(new URL("../public/phones/manifest.json", import.meta.url), "utf8")); } catch { return {}; }
})();
const PHONE_PHOTOS_CI = new Map(Object.entries(PHONE_PHOTOS).map(([k, v]) => [k.toLowerCase(), v]));
const keyOf = (s) => String(s || "").toLowerCase().replace(/\(5g\)|\b5g\b|\b4g\b/g, "").replace(/[^a-z0-9]/g, "");
const FINISH_TABS = [
  ["matte", "Matte"], ["embossed", "3D Textured"], ["transparent", "Tranzy"], ["premium-leather", "Leather"], ["sparkling", "Sparkling"],
];
const NEW_DAYS = 30;
let createdById = null;
function buyBoxFor(s, target, copy, products, allDesigns, data) {
  // Every model page with mockups gets it (owner, 9 Nov 2026; it began on the top 100).
  if (products.length < 12) return null;
  const sold = new Map(((data.homeRankings && data.homeRankings.bestsellers) || []).map((b) => [b.productId, Number(b.qty) || 0]));
  const priceOf = (p) => {
    const live = (p.variants || []).filter((v) => v.available && Number(v.price) > 0).map((v) => Number(v.price));
    return live.length ? Math.min(...live) : 0;
  };
  const ranked = products
    .filter((p) => p.mockupUrl && priceOf(p) > 0)
    .map((p, i) => ({ p, i }))
    .sort((a, b) => (sold.get(b.p._id) || 0) - (sold.get(a.p._id) || 0) || a.i - b.i)
    .map(({ p }) => ({ _id: p._id, slug: p.slug, title: p.title, design: p.design || null, mockupUrl: p.mockupUrl, price: priceOf(p), finish: p.finishType || null }));
  const designs = ranked.slice(0, 30);
  if (designs.length < 12) return null;
  /*
   * Finish tabs, so nobody takes the first rows for the whole range: each tab
   * says how many designs that finish has for this phone (all of them, in the
   * grid and the listing) and shows its best sellers that have a photo here.
   */
  const inStock = allDesigns.filter((p) => (p.variants || []).some((v) => v.available));
  const tabs = [{ key: "best", label: "Best sellers", count: inStock.length, slugs: designs.map((d) => d.slug) }];
  const extra = [];
  for (const [key, label] of FINISH_TABS) {
    const list = ranked.filter((d) => d.finish === key).slice(0, 23);
    if (list.length < 4) continue;
    tabs.push({ key, label, count: inStock.filter((p) => p.finishType === key).length, slugs: list.map((d) => d.slug) });
    extra.push(...list);
  }
  /*
   * New arrivals (owner, 21 Dec 2026): designs listed in the last NEW_DAYS
   * days, newest first, as the second tab, which the buy box opens on. Best
   * sellers stays tabs[0]: the page's text quotes its count. A design leaves
   * this tab by itself once it is NEW_DAYS old.
   */
  createdById ||= new Map((data.products || []).map((p) => [p._id, Number(p._creationTime || p.createdAt || 0)]));
  const since = Date.now() - NEW_DAYS * 864e5;
  const fresh = ranked
    .filter((d) => (createdById.get(d._id) || 0) >= since)
    .sort((a, b) => (createdById.get(b._id) || 0) - (createdById.get(a._id) || 0))
    .slice(0, 23);
  if (fresh.length) {
    tabs.splice(1, 0, { key: "new", label: "New arrivals", count: fresh.length, slugs: fresh.map((d) => d.slug) });
    extra.push(...fresh);
  }
  const shown = [...new Map([...designs, ...extra].map((d) => [d.slug, d])).values()];

  const ids = new Set(designs.map((d) => d._id));
  const phone = keyOf(target.brand + " " + target.model), phoneModel = keyOf(target.model);
  const reviews = (data.reviews || []).filter((r) => (!r.status || r.status === "approved") && Number(r.rating) >= 1 && Number(r.rating) <= 5
    && (ids.has(r.productId) || (r.device && [phone, phoneModel].includes(keyOf(r.device)))));
  const rating = reviews.length
    ? { value: Math.round((reviews.reduce((n, r) => n + Number(r.rating), 0) / reviews.length) * 10) / 10, count: reviews.length }
    : null;

  const url = `${SITE}/${s.slug}`;
  const name = `${target.brand} ${target.model} Skins`;
  const schema = {
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    name,
    description: copy.description,
    url,
    productGroupID: s.slug,
    brand: { "@type": "Brand", name: "GoSkinly" },
    material: "Vinyl",
    image: designs.slice(0, 6).map((d) => publicImage(d.mockupUrl)),
    variesBy: ["https://schema.org/pattern"],
    ...(rating ? { aggregateRating: { "@type": "AggregateRating", ratingValue: rating.value, reviewCount: rating.count, bestRating: 5, worstRating: 1 } } : {}),
    hasVariant: designs.map((d) => ({
      "@type": "Product",
      name: `${target.brand} ${target.model} Skin - ${d.title}`,
      ...(d.design ? { sku: `${d.design}-${keyOf(target.brand + target.model)}`.toUpperCase() } : {}),
      image: publicImage(d.mockupUrl),
      pattern: d.title,
      offers: {
        "@type": "Offer",
        url: `${url}?design=${encodeURIComponent(d.slug)}`,
        price: d.price,
        priceCurrency: "INR",
        availability: "https://schema.org/InStock",
        itemCondition: "https://schema.org/NewCondition",
        seller: { "@type": "Organization", name: "GoSkinly" },
        ...offerShippingAndReturns(d.price, data.shipping),
      },
    })),
  };
  return { name, designs: shown, tabs, rating, schema };
}

async function seoPageData(project, seoDocs, data, variantsByProduct) {
  const collectionName = new Map(data.collections.map((c) => [c._id, c.name]));
  const collectionsByProduct = new Map();
  for (const r of data.memberships) {
    const name = collectionName.get(r.collectionId);
    if (!name || !r.productId) continue;
    if (!collectionsByProduct.has(r.productId)) collectionsByProduct.set(r.productId, new Set());
    collectionsByProduct.get(r.productId).add(name);
  }

  const resolved = seoDocs.map((s) => ({ s, target: resolveSeoTarget(s, data.models, data.collections.map((c) => c.name)) }));

  // A device's own SEO page, so brand pages can link models to it.
  const pageForModel = new Map();
  const pageForBrandGadget = new Map();
  for (const { s, target } of resolved) {
    if (target.kind === "model") pageForModel.set(`${target.brand}|${target.model}`, s.slug);
    // A brand page that is about one gadget — "dell laptop skins" — is where
    // a brand hub should send someone who wants that gadget.
    if (target.kind === "brand" && target.brand && target.gadget) {
      pageForBrandGadget.set(`${target.brand}|${target.gadget}`, s.slug);
    }
  }

  await fs.mkdir(path.join(DIST, "seo-data"), { recursive: true });
  const out = new Map();
  await pool(resolved, 8, async ({ s, target }) => {
    const sel = selectSeoProducts(target, data.products, variantsByProduct, collectionsByProduct);
    const copy = seoCopy(s, target, sel);

    /*
     * Forty-eight designs, not forty-eight rows of the same few.
     *
     * A design is a row per gadget and brand it fits — R-01 alone is 54 of
     * them — so the first forty-eight products on a phone page were about
     * eighteen designs, each shown two or three times under a different
     * brand's name. Folding them here rather than in the browser keeps the
     * page's data file the same size while filling it with distinct designs,
     * and the brand the page is about picks which copy of each survives.
     */
    let products = oneRowPerDesign(sel.products, target.brand).slice(0, 48);
    let mockups = 0;
    // Every design of this page with a photo on this phone, not just the 48
    // the grid shows: the buy box's finish tabs choose from these.
    let pictured = [];
    let allDesigns = [];
    if (target.kind === "model") {
      try {
        const rows = (await mockupRowsFor(project, target.brand, target.model)).filter((m) => mockupUrl(m));
        allDesigns = oneRowPerDesign(sel.products, target.brand);
        pictured = allDesigns.map((p) => {
          const sku = p.variants[0]?.sku;
          const m = sku && rows.find((r) => skuMatches(r.sku, sku));
          return m ? { ...p, mockupUrl: mockupUrl(m) } : null;
        }).filter(Boolean);
        products = products.map((p) => {
          const sku = p.variants[0]?.sku;
          const m = sku && rows.find((r) => skuMatches(r.sku, sku));
          if (m) mockups++;
          return m ? { ...p, mockupUrl: mockupUrl(m) } : p;
        });
        // Designs pictured on this device first, within the in-stock order.
        products.sort((a, b) => Number(b.variants.some((v) => v.available)) - Number(a.variants.some((v) => v.available)) ||
          Number(!!b.mockupUrl) - Number(!!a.mockupUrl));
      } catch (err) {
        log(`mockups for ${target.brand} ${target.model} unavailable (${err?.message || err})`);
      }
    }

    // Models with their own page first, then the page's own kind of gadget,
    // then highest model number first ("Redmi Note 13" before "Redmi Note 8").
    const ranked = [...(target.models || [])].sort(
      (a, b) =>
        Number(pageForModel.has(`${b.brand}|${b.model}`)) - Number(pageForModel.has(`${a.brand}|${a.model}`)) ||
        Number(b.category === target.gadget) - Number(a.category === target.gadget) ||
        b.model.localeCompare(a.model, "en", { numeric: true, sensitivity: "base" }),
    );
    /*
     * Every model, not a sample of them.
     *
     * The list was cut at eighty, which on Dell's 366 laptops hid four in
     * five. A long list is the point: it is the proof that the catalogue
     * really does cover the reader's device, and it is how a page reaches the
     * ones beneath it. Capped high rather than not at all — past a few hundred
     * links a page starts spreading itself too thin to help any of them.
     */
    const models = ranked.slice(0, 300).map((m) => {
      const slug = pageForModel.get(`${m.brand}|${m.model}`);
      const q = new URLSearchParams({ productType: "skin", gadget: m.category || target.gadget || "phone", brand: m.brand, model: m.model });
      return { brand: m.brand, model: m.model.replace(/\s+/g, " ").trim(), href: slug ? `/${slug}` : `/products?${q.toString()}` };
    });

    /*
     * The brand's other shelves.
     *
     * A brand page shows one gadget — whichever that brand mostly makes — so
     * Samsung's page is phones and its 74 tablets are nowhere on it. Without
     * this a visitor who wants a tablet skin is offered the entire brand grid
     * instead, every competitor's name included, and the charger page nobody
     * can reach from anywhere is never reached.
     */
    const brandGadgets = target.brand
      ? Object.entries(
          (data.models || [])
            .filter((m) => m && m.isActive !== false && m.brandName === target.brand && m.category)
            .reduce((acc, m) => ({ ...acc, [m.category]: (acc[m.category] || 0) + 1 }), {}),
        )
          .map(([gadget, count]) => ({
            gadget,
            count,
            slug: pageForBrandGadget.get(`${target.brand}|${gadget}`) || null,
            href:
              pageForBrandGadget.get(`${target.brand}|${gadget}`)
                ? `/${pageForBrandGadget.get(`${target.brand}|${gadget}`)}`
                : `/products?${new URLSearchParams({ productType: "skin", gadget, brand: target.brand }).toString()}`,
          }))
          .sort((a, b) => b.count - a.count)
      : [];

    /*
     * MacBooks, iPads, Mac minis, cameras and lenses have no per-model mockups, but every model
     * of one kind takes the same designs and the listing photo already shows
     * the design on that kind of device. Those photos stand in, so these pages
     * sell from the first screen too (owner, 9 Nov 2026); the box says the
     * photo is a preview and the skin is cut for the exact model.
     */
    let genericPhotos = false;
    if (target.kind === "model" && ["laptop", "tablet", "mac-mini", "camera", "lens", "action-camera", "pocket-camera"].includes(target.gadget) && pictured.length < 12) {
      if (!allDesigns.length) allDesigns = oneRowPerDesign(sel.products, target.brand);
      pictured = allDesigns.map((p) => {
        const img = (p.images || []).map((i) => (typeof i === "string" ? i : i?.url)).find(liveImage);
        return img ? { ...p, mockupUrl: img } : null;
      }).filter(Boolean);
      genericPhotos = pictured.length >= 12;
    }
    const buyBox = target.kind === "model" ? buyBoxFor(s, target, copy, pictured, allDesigns, data) : null;
    if (buyBox && genericPhotos) buyBox.generic = true;

    /*
     * The rest of this phone's in-stock designs, past the 48 the grid shows, as
     * ids (the page already loads catalogue.json for the products) and the
     * photo on this phone where we have one. The grid's "Show more" draws them
     * in place, so the buy box's "+281 more" can scroll down instead of
     * sending the shopper to another page. Buy-box pages only.
     */
    const shownIds = new Set(products.map((p) => p._id));
    const photoOf = new Map(pictured.map((p) => [p._id, p.mockupUrl]));
    const more = buyBox
      ? allDesigns
          .filter((p) => !shownIds.has(p._id) && (p.variants || []).some((v) => v.available))
          .map((p, i) => ({ p, i }))
          .sort((a, b) => Number(photoOf.has(b.p._id)) - Number(photoOf.has(a.p._id)) || a.i - b.i)
          .map(({ p }) => (photoOf.has(p._id) ? [p._id, photoOf.get(p._id)] : [p._id]))
      : null;

    // The phone's own back photo (public/phones/manifest.json, official renders on white) for the compact hero.
    // Matched without letter case: model names get tidied ("SMART 6" -> "Smart 6").
    const heroPhone = target.kind === "model" ? PHONE_PHOTOS_CI.get(`${target.brand}|${target.model}`.toLowerCase()) : undefined;

    const info = {
      ...(buyBox ? { buyBox } : {}),
      ...(heroPhone ? { heroPhone } : {}),
      ...(more && more.length ? { more } : {}),
      slug: s.slug,
      target: { ...target, models: undefined },
      brandGadgets,
      title: copy.title,
      description: copy.description,
      listing: copy.listing,
      total: sel.total,
      inStock: sel.inStock,
      minPrice: sel.minPrice,
      finishes: sel.finishes,
      mockups,
      models,
      products,
      builtAt: Date.now(),
    };
    await fs.writeFile(path.join(DIST, "seo-data", `${s.slug}.json`), JSON.stringify(info));
    out.set(s.slug, info);
  });
  return out;
}

// ─── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const template = await fs.readFile(path.join(DIST, "index.html"), "utf8");
  if (!template.includes("<!--seo-head-->")) {
    log("index.html has no <!--seo-head--> placeholder; nothing to do");
    return;
  }

  // The shells first: nothing below may leave the site without them.
  const shell = template.replace(/\s*<link rel="preload" as="image" data-hero[^>]*>/g, "");
  await fs.writeFile(
    path.join(DIST, "app.html"),
    shell.replace("<!--seo-head-->", "").replace("<!--seo-body-->", ""),
  );
  await fs.writeFile(
    path.join(DIST, "404.html"),
    shell
      .replace("<!--seo-head-->", '<meta name="robots" content="noindex" />')
      .replace("<!--seo-body-->", ""),
  );

  const project = await projectId();
  let data = null;
  try {
    const [products, variants, seoPages, categories, shipping, models, collections, memberships] = await Promise.all([
      readCollection(project, "products"),
      readCollection(project, "variants"),
      readCollection(project, "seoPages"),
      readCollection(project, "productCategoriesConfig").catch(() => []),
      readCollection(project, "settings").catch(() => []),
      readCollection(project, "supportedModels"),
      readCollection(project, "collections"),
      readCollection(project, "collectionProducts"),
    ]);
    const [sections, sectionCards, heroSlides, homepageSettings] = await Promise.all([
      readCollection(project, "homepageSections").catch(() => []),
      readCollection(project, "homepageSectionCards").catch(() => []),
      readCollection(project, "heroSlides").catch(() => []),
      readCollection(project, "homepageSettings").catch(() => null),
    ]);
    // Ratings for the Product markup. A separate read because a site with no
    // reviews yet must still build.
    const reviews = await readApprovedReviews(project).catch((e) => { log(`warning: reviews not read (${e?.message || e})`); return []; });
    const autoGuides = await readPublishedGuides(project).catch((e) => { log(`warning: generated guides not read (${e?.message || e})`); return []; });
    // `shipping` above is every settings document; the pages want the shipping one,
    // and the homepage rows want the bestseller ranking (settings/homeRankings).
    const settingsRows = Array.isArray(shipping) ? shipping : [];
    data = {
      products, variants, seoPages, categories, models, collections, memberships, sections, sectionCards, reviews, heroSlides, autoGuides,
      homepageSettings: Array.isArray(homepageSettings) ? homepageSettings.find((r) => r._id === "default") || null : undefined,
      shipping: settingsRows.find((r) => r._id === "shipping") || null,
      homeRankings: settingsRows.find((r) => r._id === "homeRankings") || null,
      // The model pages that get the buy box (functions/src/mockupTodo.ts).
      buyBoxModels: settingsRows.find((r) => r._id === "buyBoxModels") || null,
    };
  } catch (err) {
    log(`Firestore unreachable (${err?.message || err}); writing static pages only`);
  }

  if (data?.homepageSettings !== undefined) {
    const hs = data.homepageSettings || {};
    announcementSeed = {
      enabled: hs.announcementEnabled === true,
      text: String(hs.announcementText || ""),
      endsAt: Number(hs.announcementEndsAt) || 0,
    };
  }

  if (!data) {
    // Firestore is unreachable: the three hub pages ship with their heads and
    // headings and without the catalogue they would otherwise list.
    const bare = staticPages(null);
    for (const p of bare) await writePage(p.route, render(template, p));
    await writeSitemaps(bare, []);
    await writeHtaccess(false);
    return;
  }

  const variantsByProduct = new Map();
  for (const v of data.variants) {
    if (!v.productId) continue;
    if (!variantsByProduct.has(v.productId)) variantsByProduct.set(v.productId, []);
    variantsByProduct.get(v.productId).push(v);
  }
  const categoryNames = Object.fromEntries(
    data.categories.filter((c) => c.slug && c.name).map((c) => [c.slug, c.name]),
  );

  const active = data.products.filter((p) => p.status === "active" && p.slug && !/[/?#\s]/.test(p.slug));

  /*
   * A catalogue that came back empty is a bad read, not an empty shop.
   *
   * On the night the admin's "Delete all products" took 1,938 products with
   * it, this script ran happily against the hole it left: it wrote 358 landing
   * pages with nothing to sell, no product pages at all, and a sitemap that
   * dropped 1,997 URLs. The deploy that followed would have handed Google a
   * site where every product page 404s — a far more expensive failure than the
   * deletion, which was fixable in minutes.
   *
   * The shop has had products since the day it opened, so zero of them beside
   * a full set of SEO pages and models can only mean the read failed. Stopping
   * leaves the previous build in place, which is exactly right: yesterday's
   * pages are worth more than today's empty ones.
   */
  if (!active.length && (data.seoPages.length || data.models.length)) {
    log(`refusing to build: 0 products, but ${data.seoPages.length} SEO pages and ${data.models.length} models were read`);
    log("the previous deploy stays live; check the catalogue before rebuilding");
    throw Object.assign(new Error("empty catalogue"), { fatal: true });
  }

  const productSlugs = new Set(active.map((p) => p.slug));
  const seoDocs = data.seoPages
    .filter((s) => s.isPublished && s.slug && /^[a-z0-9][a-z0-9-]*$/.test(s.slug))
    .filter((s) => !REDIRECTED_SLUGS.has(s.slug) && !RESERVED.has(s.slug) && !productSlugs.has(s.slug));
  /*
   * The SEO pages are worked out before the product pages now, because a
   * product page wants to link to the pages its design is sold on and those
   * are decided here. Nothing else about the order changed.
   */
  /*
   * Written now rather than before the catalogue was read, because these three
   * are what the hub links come from. Their routes are fixed either way, so
   * `knownPaths` below is unaffected by the move.
   */
  // What the homepage's two first queries will return, shaped exactly as
  // firebase-hooks shapes them: active rows in order, section config parsed
  // from the JSON string some sections store it as.
  const asObject = (c) => { if (typeof c !== "string") return c; try { return JSON.parse(c); } catch { return {}; } };
  const liveSlides = (data.heroSlides || [])
    .filter((x) => x.isActive === true)
    .sort((a, b) => (a.order || 0) - (b.order || 0));
  const liveSections = (data.sections || [])
    .filter((x) => x.isActive === true)
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((x) => ({ ...x, config: asObject(x.config) }));
  const heroLocal = liveSlides.length ? await localHero(liveSlides[0]) : {};
  /*
   * The catalogue's counts, once: the homepage head (staticPages), its seed
   * (Index.tsx's Helmet), the "Why Skinly" tiles and llms.txt all use these.
   */
  const activeModels = (data.models || []).filter((m) => m.isActive !== false);
  const catalogueStats = {
    models: activeModels.length,
    brands: new Set(activeModels.map((m) => String(m.brandName || "").trim().toLowerCase()).filter(Boolean)).size,
    designs: new Set(active.filter((p) => p.productCategory === "skin").map((p) => designCode(p, variantsByProduct.get(p._id)) || p._id)).size,
  };
  log(`catalogue stats: ${JSON.stringify(catalogueStats)}`);
  const home = liveSlides.length ? {
    seed: {
      catalogueStats,
      "homepage.getActiveHeroSlides": liveSlides,
      "homepage.getActiveHomepageSections": liveSections,
      // Whether the notice bar is up decides where the header and the page
      // sit (Index.tsx headerOffset). Guessed until Firestore answered, a
      // wrong guess moved the whole page 28px once the answer came. Shaped as
      // the hook returns it: the document's fields, no id.
      ...(data.homepageSettings !== undefined
        ? { "homepage.getHomepageSettings": data.homepageSettings && (({ _id, ...rest }) => rest)(data.homepageSettings) }
        : {}),
      heroLocal,
    },
    shell: homeShell(liveSlides[0], heroLocal),
  } : null;
  {
    // The copy's counts (src/lib/category-paths.mjs) may undersell, never oversell.
    const modelsNow = (data.models || []).filter((m) => m.isActive !== false).length;
    const designsNow = new Set(active.filter((p) => p.productCategory === "skin")
      .flatMap((p) => (variantsByProduct.get(p._id) || []).map((v) => String(v.sku || "").toUpperCase().match(/^([A-Z]{1,3})-?(\d{1,4})/))
      .filter(Boolean).map((m) => `${m[1]}-${Number(m[2])}`))).size;
    const tag = (claimed, now, what) => now < claimed
      ? console.warn(`[prerender] WARNING: copy claims ${claimed}+ ${what} but the catalogue has ${now}; lower CATALOGUE_CLAIMS`)
      : now >= claimed * 1.25 && console.log(`[prerender] note: ${now} ${what} now, copy says ${claimed}+; CATALOGUE_CLAIMS can go up`);
    tag(CATALOGUE_CLAIMS.models, modelsNow, "models");
    tag(CATALOGUE_CLAIMS.designs, designsNow, "designs");
  }
  const guides = allGuides(data.autoGuides);
  const statics = staticPages(siteHub(active, data.models, new Set(seoDocs.map((d) => d.slug))), home, catalogueStats, guides);
  // The generated guides for the app (src/lib/guides-feed.ts); the hand-written ones ship in its bundle.
  await fs.mkdir(path.join(DIST, "data"), { recursive: true });
  await fs.writeFile(path.join(DIST, "data", "guides-auto.json"), JSON.stringify({ guides: guides.filter((g) => g.auto) }));
  log(`guides: ${guides.length} (${guides.filter((g) => g.auto).length} generated)`);
  /*
   * /reviews in the plain HTML: the reviews themselves, not one line about
   * them — what a reader without JavaScript (an AI crawler) can quote. No
   * review schema on it: ratings of the shop itself are not eligible, and
   * each product page carries its own.
   */
  const reviewsPage = statics.find((p) => p.route === "/reviews");
  const shown = (data.reviews || []).filter((r) => r.status === "approved" && Number(r.rating) >= 1)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, 60);
  if (reviewsPage && shown.length) {
    const avg = shown.reduce((s2, r) => s2 + Number(r.rating), 0) / shown.length;
    reviewsPage.body = `<h1>Customer reviews</h1><p>${shown.length} reviews from verified buyers, average ${avg.toFixed(1)} out of 5. Every review is tied to a delivered GoSkinly order.</p><ul>` +
      shown.map((r) => `<li><p><strong>${"★".repeat(Math.round(Number(r.rating)))}${"☆".repeat(5 - Math.round(Number(r.rating)))}</strong> ${esc(r.title || "")}</p>` +
        (r.comment ? `<p>“${esc(String(r.comment).slice(0, 600))}”</p>` : "") +
        `<p>— ${esc(r.userName || "Verified buyer")}${r.city ? `, ${esc(r.city)}` : ""}${r.device ? ` · ${esc(r.device)}` : ""}${r.productSlug ? ` · <a href="${SITE}/products/${esc(r.productSlug)}">${esc(r.productTitle || "the design")}</a>` : ""}</p></li>`).join("") +
      `</ul><p><a href="${SITE}/products">Shop all skins</a> · <a href="${SITE}/real-photos">Real photos</a></p>`;
  }

  /*
   * /real-photos' list, built here (src/pages/real-photos/page.tsx). The page
   * read 600 rows from Firestore after the bundle and the SDK had loaded, and
   * only then asked for a single photo: Lighthouse mobile LCP 8.4 s
   * (22 Nov 2026). The file is preloaded with the HTML, the first photo too;
   * the page still asks Firestore afterwards for any taken since this build.
   * No order numbers: the page doesn't show them.
   */
  const realPhotoRows = await readCollection(project, "realPhotos").catch(() => []);
  const realPhotoList = realPhotoRows.filter((r) => !r.hidden && r.imageUrl)
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, 600)
    .map((r) => ({ _id: r._id, imageUrl: r.imageUrl, designCode: r.designCode || "", gadget: r.gadget || "", productId: r.productId || "",
      productSlug: r.productSlug || "", productTitle: r.productTitle || "", brand: r.brand || "", model: r.model || "", createdAt: Number(r.createdAt || 0) }));
  await fs.writeFile(path.join(DIST, "data", "real-photos.json"), JSON.stringify({ photos: realPhotoList }));
  const realPhotosPage = statics.find((p) => p.route === "/real-photos");
  if (realPhotosPage && realPhotoList.length) {
    realPhotosPage.dataPreload = "/data/real-photos.json";
    // The grid's own URLs (responsiveImg widths 240/360/480), so the shell shows the files the app will.
    const gridPhoto = (url) => {
      const key = r2KeyOf(url);
      if (!key || !sizedMockup(key, 240)) return null;
      const ws = [...new Set([240, 360, 480].map((w) => sizedWidthOf(key, w)))].sort((a, b) => a - b);
      return { src: `${CDN_HOST}sized/${sizedWidthOf(key, 360)}/${key}`, srcset: ws.map((w) => `${CDN_HOST}sized/${w}/${key} ${w}w`).join(", "),
        sizes: "(min-width: 1024px) 25vw, (min-width: 768px) 33vw, 50vw" };
    };
    const firstRow = realPhotoList.slice(0, 4).map((r) => gridPhoto(r.imageUrl));
    if (firstRow.every(Boolean)) {
      realPhotosPage.lcpPhoto = firstRow[0];
      realPhotosPage.realShell = { count: realPhotoList.length, photos: firstRow };
    }
  }

  for (const p of statics) await writePage(p.route, render(template, p));

  const seoInfo = await seoPageData(project, seoDocs, data, variantsByProduct);
  /*
   * Every path this build actually writes, so a link in the generated copy
   * that points anywhere else is dropped rather than shipped as a 404.
   */
  const knownPaths = new Set([
    "/", "/products", "/devices", "/magneto-x",
    ...statics.map((p) => p.route),
    ...seoDocs.map((d) => `/${d.slug}`),
    ...active.map((p) => `/products/${p.slug}`),
  ]);
  // A guide that links to a page this build doesn't write is a broken promise; say which.
  const categoryPaths = new Set(Object.values(CATEGORY_PAGES).map((c) => c.path));
  for (const g of guides) {
    const dead = guideLinks(g).filter((l) => { const p = l.replace(/[?#].*$/, ""); return !knownPaths.has(p) && !categoryPaths.has(p); });
    if (dead.length) log(`warning: guide ${g.slug} links to pages this build doesn't write: ${dead.join(", ")}`);
    const issues = g.auto ? [] : guideIssues(g, { minWords: 500 });
    if (issues.length) log(`warning: guide ${g.slug}: ${issues.join("; ")}`);
  }
  /*
   * One landing page per phone. Some phones have two (samsung-galaxy-s24-ultra-skins
   * and …-5g-skins, one-plus-13-skins and oneplus-13-skins): the same products,
   * buy box and ProductGroup under two URLs, which splits their ranking and
   * repeats the same structured data. The cleaner URL keeps the page ("oneplus"
   * as the brand spells it, then the shorter one); the other is not written,
   * leaves the sitemap and 301s to it (.htaccess).
   */
  const dupRedirects = new Map();  // losing slug -> winning slug
  {
    const byPhone = new Map();
    for (const info of seoInfo.values()) {
      const t = info?.target;
      if (!info || t?.kind !== "model" || !t.brand || !t.model || !(info.total > 0)) continue;
      const key = `${t.brand}|${t.model}`;
      byPhone.set(key, [...(byPhone.get(key) || []), info.slug]);
    }
    const rank = (slug) => [/(^|-)one-plus-/.test(slug) ? 1 : 0, slug.length, slug];
    for (const slugs of byPhone.values()) {
      if (slugs.length < 2) continue;
      const sorted = [...slugs].sort((a, b) => {
        const ra = rank(a), rb = rank(b);
        return ra[0] - rb[0] || ra[1] - rb[1] || String(ra[2]).localeCompare(String(rb[2]));
      });
      for (const loser of sorted.slice(1)) dupRedirects.set(loser, sorted[0]);
    }
    if (dupRedirects.size) log(`duplicate model pages: ${dupRedirects.size} now 301 to their phone's main page`);
    // Links to a retired duplicate point at the page it moved to (no 301 hop inside the site).
    if (dupRedirects.size) {
      for (const info of seoInfo.values()) {
        let changed = false;
        for (const m of info?.models || []) {
          const to = m.href && dupRedirects.get(m.href.replace(/^\//, ""));
          if (to) { m.href = `/${to}`; changed = true; }
        }
        if (changed) await fs.writeFile(path.join(DIST, "seo-data", `${info.slug}.json`), JSON.stringify(info));
      }
    }
  }

  /*
   * Each phone's own landing page, for the buy box's "change model": picking
   * another phone there opens that phone's page, not a product page. Fetched
   * only when someone changes the model. Where two pages name one model, the
   * one with a buy box (or more designs) wins.
   */
  {
    const pages = {};
    const weight = (i) => (i.buyBox ? 1e6 : 0) + (i.total || 0);
    for (const info of seoInfo.values()) {
      const t = info?.target;
      if (!info || t?.kind !== "model" || !t.brand || !t.model || !(info.total > 0) || dupRedirects.has(info.slug)) continue;
      const key = `${t.brand}|${t.model}`;
      const cur = pages[key] && seoInfo.get(pages[key]);
      if (!cur || weight(info) > weight(cur)) pages[key] = info.slug;
    }
    await fs.mkdir(path.join(DIST, "data"), { recursive: true });
    const buyBox = Object.keys(pages).filter((k) => seoInfo.get(pages[k])?.buyBox);
    await fs.writeFile(path.join(DIST, "data", "model-pages.json"), JSON.stringify({ pages, buyBox }));
    log(`model pages index: ${Object.keys(pages).length} phones, ${buyBox.length} with a buy box`);
  }
  const themes = themeIndex(seoDocs, seoInfo);
  if (themes.length) log(`themes: ${themes.length} style pages, now linked from /skins and from every gadget page`);
  const seo = seoDocs.filter((s) => !dupRedirects.has(s.slug)).map((s) => seoPage(s, seoInfo.get(s.slug), knownPaths, themes));
  if (safeHtml.dead) log(`dropped ${safeHtml.dead} generated links pointing at pages that do not exist`);
  for (const p of seo) await writePage(p.route, render(template, p));

  /*
   * Which landing pages each design appears on, by turning the page → products
   * index the other way up. A design fits hundreds of devices, so the list is
   * capped: twelve links a shopper might follow, not a wall nobody reads and
   * Google discounts.
   */
  const pagesForProduct = new Map();
  for (const info of seoInfo.values()) {
    if (!info || info.total === 0) continue;
    for (const prod of info.products || []) {
      if (!prod?._id) continue;
      const list = pagesForProduct.get(prod._id) || [];
      // `info.listing` is a query-string URL, not a name — using it here put
      // "/products?productType=skin&brand=Samsung…" in the link text.
      if (list.length < 12) list.push({ slug: info.slug, title: info.title || info.slug });
      pagesForProduct.set(prod._id, list);
    }
  }

  // Designs like this one: same gadget and same finish, which is what a
  // shopper who did not want this pattern is actually looking for.
  const siblings = new Map();
  for (const p of active) {
    const key = `${p.gadgetCategory || ""}|${p.finishType || ""}`;
    siblings.set(key, [...(siblings.get(key) || []), p]);
  }

  const reviewsByProduct = new Map();
  // Approved reviews only; a pending or rejected one is not on the page either.
  for (const r of (data.reviews || []).filter((r) => !r.status || r.status === "approved")) {
    if (!r?.productId) continue;
    reviewsByProduct.set(r.productId, [...(reviewsByProduct.get(r.productId) || []), r]);
  }
  if (reviewsByProduct.size) log(`reviews: ${data.reviews.length} across ${reviewsByProduct.size} products`);

  const productPages = active.map((p) =>
    productPage(p, variantsByProduct.get(p._id) || [], categoryNames, data.shipping, {
      fits: pagesForProduct.get(p._id) || [],
      similar: (siblings.get(`${p.gadgetCategory || ""}|${p.finishType || ""}`) || [])
        .filter((q) => q._id !== p._id)
        .slice(0, 8)
        .map((q) => ({ slug: q.slug, title: q.title })),
    }, reviewsByProduct.get(p._id) || []),
  );
  for (const p of productPages) await writePage(p.route, render(template, p));

  const magneto = magnetoPage(active, variantsByProduct);
  await writePage(magneto.route, render(template, magneto));

  // The tags the homepage's rows are built from: Top Picks' tabs and each
  // Most Trendy section's own. A section's config is saved either as an
  // object or as a JSON string (read the same way in firebase-hooks.tsx).
  const configOf = (c) => { if (c && typeof c === "object") return c; try { return JSON.parse(c) || {}; } catch { return {}; } };
  const homeTags = new Set(["bestseller", "new", "trending"]);
  for (const sec of data.sections || []) {
    if (sec.isActive === false) continue;
    const cfg = configOf(sec.config);
    if (sec.sectionType === "most_trendy") (Array.isArray(cfg.tags) ? cfg.tags : []).forEach((t) => homeTags.add(String(t).trim()));
    if (sec.sectionType === "top_picks") (Array.isArray(cfg.tabs) ? cfg.tabs : []).forEach((t) => t?.tag && homeTags.add(String(t.tag).trim()));
  }
  const rows = homeRows(active, variantsByProduct, seoInfo, themes, data.homeRankings);
  /*
   * The numbers behind the homepage's "Why Skinly" tiles, counted here so
   * they are always true and cost the page nothing: models we cut for,
   * designs, packing-table photos, and approved reviews.
   */
  const realPhotos = realPhotoRows;
  const approved = (data.reviews || []).filter((r) => r.status === "approved" && Number(r.rating) >= 1);
  rows.stats = {
    models: catalogueStats.models,
    brands: catalogueStats.brands,
    designs: catalogueStats.designs,
    realPhotos: realPhotos.filter((r) => !r.hidden && r.imageUrl).length,
    reviews: approved.length,
    rating: approved.length ? Math.round((approved.reduce((sum, r) => sum + Number(r.rating), 0) / approved.length) * 10) / 10 : 0,
  };
  log(`home stats: ${JSON.stringify(rows.stats)}`);
  log(`home rows: ${rows.bestsellers.length} bestsellers, ${rows.newDrops.length} new, ${rows.vibes.length} vibes, ${rows.sets.length} matching sets`);
  const catalogueBytes = await writeCatalogue(active, variantsByProduct, brandLogos(data.sections || [], data.sectionCards || []), themes, [...homeTags], rows);
  const feedItems = await writeMerchantFeed(active, variantsByProduct);
  console.log(`[prerender] merchant feed: ${feedItems} items`);
  log(`catalogue: ${active.length} products, ${Math.round(catalogueBytes / 1024)} KB`);
  const modelFile = await writeModels(data.models);
  log(`models: ${modelFile.count} active, ${Math.round(modelFile.bytes / 1024)} KB`);

  const categories = categoryPages(active, variantsByProduct, themes);
  for (const p of categories) await writePage(p.route, render(template, p));

  // The listing points skins-for-one-gadget at these pages; say so if one is gone.
  const published = new Set(seo.map((p) => p.route));
  for (const [gadget, route] of Object.entries(GADGET_PAGES)) {
    if (!published.has(route)) log(`warning: ${gadget} listings canonicalise to ${route}, which is not a published SEO page`);
  }

  const indexable = [...statics, magneto, ...categories.filter((p) => !p.empty), ...seo.filter((p) => !p.empty)];
  await writeSitemaps(indexable, productPages);
  await writeLlmsTxt({ statics: [...statics, magneto], categories: categories.filter((p) => !p.empty), seo, seoDocs, seoInfo, stats: rows.stats });
  await fs.writeFile(path.join(DIST, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
  await submitIndexNow([...indexable, ...productPages]);
  const retired = data.products.filter((p) =>
    p.status === "archived" && p.slug && /^[a-z0-9][a-z0-9-]*$/.test(p.slug) && !productSlugs.has(p.slug) &&
    typeof p.redirectTo === "string" && /^\/[a-z0-9/-]*$/.test(p.redirectTo)
  );
  const legacy = await legacyRedirects(active, variantsByProduct);
  const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [from, to] of dupRedirects) legacy.push(`RewriteRule ^${reEsc(from)}$ ${SITE}/${to} [R=301,L]`);
  await writeHtaccess(true, retired, legacy);
  if (retired.length) log(`redirects: ${retired.length} retired listings`);
  if (legacy.length) log(`redirects: ${legacy.length} old-store URLs`);
  const kinds = {};
  for (const i of seoInfo.values()) kinds[i.target.kind] = (kinds[i.target.kind] || 0) + 1;
  log(`wrote ${statics.length + 1} static, ${categories.length} category, ${productPages.length} product and ${seo.length} SEO pages`);
  log(`SEO pages by kind ${JSON.stringify(kinds)}; ${seo.filter((p) => p.empty).length} with nothing to sell (noindex)`);
}

main().catch(async (err) => {
  // Never fail the build over this; the catch-all in .htaccess still serves the app.
  console.error("[prerender] failed:", err);
  try {
    await fs.access(path.join(DIST, "app.html"));
  } catch {
    const t = await fs.readFile(path.join(DIST, "index.html"), "utf8").catch(() => "");
    if (t) await fs.writeFile(path.join(DIST, "app.html"), t);
  }
  /*
   * One exception to "never fail the build".
   *
   * Everything else here degrades to the app shell, which still serves every
   * page — slower for a crawler, fine for a person. An empty catalogue is
   * different: shipping it replaces a site of 2,000 indexed pages with a shell
   * that has nothing to render. Failing the build is what keeps the previous
   * deploy, and the previous deploy is the correct site.
   */
  if (err?.fatal) process.exit(1);
});
