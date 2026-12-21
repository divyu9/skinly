import { useEffect, useRef, useState } from "react";
import { useLiveInStock } from "@/lib/live-stock";
import { Link, useSearchParams } from "react-router-dom";
import { StarIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { QuickBuyBody } from "@/components/home/quick-buy.tsx";
import { responsiveImg } from "@/lib/image-cdn";
import type { SeoPageData } from "../use-seo-page-data";

/**
 * Buy on the model page itself: the chosen design on this very phone, a row of
 * designs to pick from, and the same finish / coverage / Smart Setup / Add to
 * cart as the product page (QuickBuyBody), with the phone already set.
 *
 * Only where the build gave the page a buy box (scripts/prerender.mjs
 * buyBoxFor: the top 100 models with mockups done). It sits above the design
 * grid and adds nothing the page's H1, copy or FAQ depended on. `?design=`
 * opens on that design: the variant URLs in the page's ProductGroup point
 * here, so Google's link lands on the design it showed.
 */
export default function ModelBuyBox({ data, hasH1 = false, onSeeAll }: {
  data: SeoPageData; hasH1?: boolean;
  /** Scroll to the grid below, showing this finish (null: all). */
  onSeeAll?: (finish: string | null) => void;
}) {
  const box = data.buyBox!;
  const t = data.target;
  const [params, setParams] = useSearchParams();
  const bySlug = new Map(box.designs.map((x) => [x.slug, x]));
  // Older seo-data (before the tabs) has none: one "Best sellers" row of all.
  const tabs = box.tabs?.length ? box.tabs : [{ key: "best", label: "Best sellers", count: data.total, slugs: box.designs.map((x) => x.slug) }];
  // Opens on New arrivals when the build made that tab (owner, 21 Dec 2026), so the latest designs come first.
  const startTab = tabs.find((x) => x.key === "new" && x.slugs.some((s) => bySlug.has(s))) || tabs[0];
  const [slug, setSlug] = useState(() => (bySlug.has(params.get("design") || "")
    ? params.get("design")!
    : (startTab.slugs.find((s) => bySlug.has(s)) || box.designs[0].slug)));
  const d = bySlug.get(slug) || box.designs[0];
  const minPrice = Math.min(...box.designs.map((x) => x.price));
  const [tabKey, setTabKey] = useState(startTab.key);
  const tab = tabs.find((x) => x.key === tabKey) || tabs[0];
  /*
   * Stock as it is now, not as the night's build saw it: a design sold out (or
   * its roll recounted) today leaves the swatches, so the first screen only
   * offers what can be bought (owner, 10 Nov 2026). It stays in the grid below,
   * at the end. Until the read comes back, the build's list is shown.
   */
  const live = useLiveInStock(box.designs.map((x) => x._id));
  const soldOut = (x: { _id: string }) => live?.get(x._id) === false;
  const SHOW = 17;  // three rows of six on desktop, the last tile is "+N more"
  const swatches = tab.slugs.map((x) => bySlug.get(x)).filter((x) => x && !soldOut(x)).slice(0, SHOW) as typeof box.designs;
  // Opened without a chosen design: once stock is known, start on one that is in stock.
  const chosenByLink = bySlug.has(params.get("design") || "");
  useEffect(() => {
    if (!live || chosenByLink || !soldOut(d)) return;
    const first = swatches[0];
    if (first) setSlug(first.slug);
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = Math.max(0, tab.count - swatches.length);
  // Every design is on this page, in the grid below (with its "Show more").
  const toGrid = (e: React.MouseEvent) => {
    e.preventDefault();
    // The grid filters by finish; New arrivals is not one, and the grid is already newest first.
    if (onSeeAll) onSeeAll(tab.key === "best" || tab.key === "new" ? null : tab.key);
    else document.getElementById("all-designs")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const touchX = useRef<number | null>(null);
  const photo = useRef<HTMLDivElement>(null);
  // On a short phone the photo can still be above the fold when a thumb is
  // tapped: bring it back just under the header so the change is seen.
  const showPhoto = () => {
    const el = photo.current;
    if (!el || window.innerWidth >= 768) return;
    const top = el.getBoundingClientRect().top;
    if (top < 64) window.scrollBy({ top: top - 72, behavior: "smooth" });
  };

  // Swipe or arrow: the next design in the thumbnails below (which follow), round the end.
  const step = (dir: 1 | -1) => {
    const list = swatches.map((x) => x.slug);
    if (!list.length) return;
    const at = list.indexOf(d.slug);
    pick(list[(at + dir + list.length) % list.length]);
  };

  const pick = (next: string) => {
    setSlug(next);
    const q = new URLSearchParams(params);
    q.set("design", next);
    setParams(q, { replace: true, preventScrollReset: true });
  };

  return (
    <section className="border-b-2 border-ink/10 bg-background" aria-label={`Buy ${box.name}`}>
      <div className={`container mx-auto max-w-6xl px-3 sm:px-4 ${hasH1 ? "pb-8 pt-4 md:pb-12 md:pt-6" : "py-8 md:py-12"}`}>
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-10">
          {/* The design on this phone */}
          <div>
            {/* Full size: the photo is what sells (owner). Swipe or the arrows change the design; the thumbnails follow. */}
            <div
              ref={photo}
              className="sticker relative overflow-hidden rounded-3xl border-2 border-ink bg-card"
              onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
              onTouchEnd={(e) => {
                const dx = e.changedTouches[0].clientX - (touchX.current ?? e.changedTouches[0].clientX);
                touchX.current = null;
                if (Math.abs(dx) < 40) return;
                step(dx < 0 ? 1 : -1);
              }}
            >
              <img
                key={d.mockupUrl}
                {...responsiveImg(d.mockupUrl, [480, 720, 960], "(min-width: 768px) 560px, calc(100vw - 24px)")}
                alt={box.generic ? `${d.title} (design preview)` : `${t.brand} ${t.model} skin: ${d.title}`}
                width={960}
                height={960}
                // The page's LCP; the build preloads the first one from <head>.
                fetchPriority="high"
                className="aspect-square w-full object-contain"
                draggable={false}
              />
              {swatches.length > 1 && (
                <>
                  <button type="button" onClick={() => step(-1)} aria-label="Previous design"
                    className="absolute left-2 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-full border-2 border-ink bg-background/90 text-ink shadow">
                    <ChevronLeftIcon className="size-5" strokeWidth={2.5} />
                  </button>
                  <button type="button" onClick={() => step(1)} aria-label="Next design"
                    className="absolute right-2 top-1/2 inline-flex size-9 -translate-y-1/2 items-center justify-center rounded-full border-2 border-ink bg-background/90 text-ink shadow">
                    <ChevronRightIcon className="size-5" strokeWidth={2.5} />
                  </button>
                  <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-ink/80 px-2 py-0.5 text-[11px] font-bold text-background">
                    {Math.max(1, swatches.findIndex((x) => x.slug === d.slug) + 1)} / {swatches.length}
                  </span>
                </>
              )}
            </div>
            {/* One line, always: a long title wrapping to two moved everything below it. */}
            <p className="mt-2 hidden truncate text-center text-xs text-muted-foreground md:block" title={`${d.title} on the ${t.brand} ${t.model}`}>
              {box.generic ? `Design preview · cut to fit your ${t.model}` : `On the ${t.brand} ${t.model}`}
            </p>
          </div>

          {/* Pick and buy */}
          <div className="min-w-0">
            {/* The page's H1 sits just above when the hero is gone; no second title then. */}
            {!hasH1 && <h2 className="text-2xl font-extrabold leading-tight sm:text-3xl">{box.name}</h2>}
            <div className={`${hasH1 ? "" : "mt-2 "}flex flex-wrap items-center gap-x-3 gap-y-1 text-sm`}>
              {box.rating && (
                <Link to="/reviews" className="inline-flex items-center gap-1 font-semibold hover:underline">
                  <StarIcon className="size-4 fill-sunny text-ink" />
                  {box.rating.value} · {box.rating.count} review{box.rating.count === 1 ? "" : "s"}
                </Link>
              )}
              {soldOut(d) ? (
                <span className="inline-flex items-center gap-1 font-semibold text-red-700 dark:text-red-400">
                  <span className="size-2 rounded-full bg-red-600" /> This design is out of stock
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                  <span className="size-2 rounded-full bg-emerald-600" /> In stock
                </span>
              )}
              <span className="text-muted-foreground">from ₹{minPrice}</span>
            </div>

            {/* Finish tabs: each says how many designs it has for this phone. */}
            <div role="tablist" aria-label="Finish" className="-mx-1 mt-4 flex gap-2 overflow-x-auto px-1 pb-1">
              {tabs.map((x) => (
                <button
                  key={x.key}
                  type="button"
                  role="tab"
                  aria-selected={x.key === tab.key}
                  onClick={() => {
                    setTabKey(x.key);
                    // The big photo follows the tab, unless the chosen design is in it.
                    if (!x.slugs.includes(d.slug) && x.slugs[0]) pick(x.slugs[0]);
                  }}
                  className={`shrink-0 rounded-full border-2 px-3 py-1.5 text-xs font-bold transition ${x.key === tab.key ? "border-ink bg-ink text-background" : "border-ink/20 bg-card hover:border-ink"}`}
                >
                  {x.label} <span className={x.key === tab.key ? "opacity-80" : "text-muted-foreground"}>{x.count}</span>
                </button>
              ))}
            </div>

            <p className="mt-3 truncate text-sm font-bold" title={d.title}>
              Design: <span className="font-semibold text-muted-foreground">{d.title}</span>
            </p>
            {/* Three rows of six with "+N more" last: the size of the range is visible at a glance (owner, 9 Nov 2026). */}
            <div className="mt-2 grid grid-cols-6 gap-1.5 sm:gap-2">
              {swatches.map((x) => (
                <button
                  key={x.slug}
                  type="button"
                  onClick={() => { pick(x.slug); showPhoto(); }}
                  aria-label={x.title}
                  aria-pressed={x.slug === d.slug}
                  className={`relative aspect-square overflow-hidden rounded-xl border-2 bg-card transition ${x.slug === d.slug ? "border-ink ring-2 ring-brand" : "border-ink/15 hover:border-ink"}`}
                >
                  <img
                    {...responsiveImg(x.mockupUrl, [120, 180], "72px")}
                    alt=""
                    loading="lazy"
                    width={120}
                    height={120}
                    className="size-full object-cover"
                  />
                  {x.slug === d.slug && (
                    <span className="absolute right-0.5 top-0.5 rounded-full bg-ink p-0.5 text-background">
                      <CheckIcon className="size-3" />
                    </span>
                  )}
                </button>
              ))}
              {more > 0 && (
                <a
                  href="#all-designs"
                  onClick={toGrid}
                  className="flex aspect-square flex-col items-center justify-center rounded-xl border-2 border-dashed border-ink bg-sunny text-center leading-tight text-ink hover:brightness-95"
                  aria-label={`See all ${tab.count} designs for the ${t.model} below`}
                >
                  <span className="text-sm font-extrabold">+{more}</span>
                  <span className="text-[10px] font-bold">more</span>
                </a>
              )}
            </div>
            {more > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                {tab.count} {tab.key === "best" ? "" : tab.key === "new" ? "new " : `${tab.label} `}designs for the {t.model} ·{" "}
                <a href="#all-designs" onClick={toGrid} className="font-semibold text-brand hover:underline">see all ↓</a>
              </p>
            )}

            <div className="mt-5">
              <QuickBuyBody slug={d.slug} onDone={() => {}} fixedDevice={{ brand: t.brand!, model: t.model! }} hideThumb />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
