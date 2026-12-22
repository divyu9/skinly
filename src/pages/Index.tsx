import { Fragment, useState, useEffect, useRef, Suspense } from "react";
import { lazyWithReload } from "@/lib/lazy-with-reload";
import { homeMeta, ORGANIZATION_LD, HOME_FAQS, HOME_FAQ_LD, type CatalogueStats } from "@/lib/category-paths.mjs";
import { homeSeedValue } from "@/lib/firebase-hooks";
import { Helmet } from "react-helmet-async";
import { AnnouncementBar } from "@/components/announcement-bar.tsx";
import { MobileHeader } from "@/components/mobile-header.tsx";
import { HeroSlider } from "@/components/hero-slider.tsx";
import { CategoryExplorer } from "@/components/category-explorer.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { DeviceSelectorDialog } from "@/pages/_components/device-selector-dialog.tsx";

// Lazy load below-the-fold and modal components for better FCP/LCP
const MobileNav = lazyWithReload(() => import("@/components/mobile-nav.tsx").then(m => ({ default: m.MobileNav })), "@/components/mobile-nav.tsx#MobileNav");
const ModelsMarquee = lazyWithReload(() => import("@/components/models-marquee.tsx").then(m => ({ default: m.ModelsMarquee })), "@/components/models-marquee.tsx#ModelsMarquee");
const ExploreModels = lazyWithReload(() => import("@/components/explore-models.tsx").then(m => ({ default: m.ExploreModels })), "@/components/explore-models.tsx#ExploreModels");
const TopPicksRows = lazyWithReload(() => import("@/components/home/home-rows.tsx").then(m => ({ default: m.TopPicksRows })), "@/components/home/home-rows.tsx#TopPicksRows");
const NewArrivalsRow = lazyWithReload(() => import("@/components/home/home-rows.tsx").then(m => ({ default: m.NewArrivalsRow })), "@/components/home/home-rows.tsx#NewArrivalsRow");
const VibeRows = lazyWithReload(() => import("@/components/home/home-rows.tsx").then(m => ({ default: m.VibeRows })), "@/components/home/home-rows.tsx#VibeRows");
const MatchingSets = lazyWithReload(() => import("@/components/home/home-rows.tsx").then(m => ({ default: m.MatchingSets })), "@/components/home/home-rows.tsx#MatchingSets");
const ExploreByBrand = lazyWithReload(() => import("@/components/explore-by-brand.tsx").then(m => ({ default: m.ExploreByBrand })), "@/components/explore-by-brand.tsx#ExploreByBrand");
const ExploreByGadget = lazyWithReload(() => import("@/components/explore-by-gadget.tsx").then(m => ({ default: m.ExploreByGadget })), "@/components/explore-by-gadget.tsx#ExploreByGadget");
const SiteFooter = lazyWithReload(() => import("@/components/site-footer.tsx").then(m => ({ default: m.SiteFooter })), "@/components/site-footer.tsx#SiteFooter");
import { RequestModelDialog } from "@/components/request-model-dialog.tsx";
const BugReportModal = lazyWithReload(() => import("@/components/bug-report-modal.tsx").then(m => ({ default: m.BugReportModal })), "@/components/bug-report-modal.tsx#BugReportModal");
const WhySkinlyProof = lazyWithReload(() => import("@/components/home/why-skinly-proof.tsx").then(m => ({ default: m.WhySkinlyProof })), "@/components/home/why-skinly-proof.tsx#WhySkinlyProof");
const ClosingSearch = lazyWithReload(() => import("@/components/home/closing-search.tsx").then(m => ({ default: m.ClosingSearch })), "@/components/home/closing-search.tsx#ClosingSearch");
const UgcVideos = lazyWithReload(() => import("@/components/ugc-videos").then(m => ({ default: m.UgcVideos })), "@/components/ugc-videos#UgcVideos");
const RealCuts = lazyWithReload(() => import("@/components/real-cuts").then(m => ({ default: m.RealCuts })), "@/components/real-cuts#RealCuts");
const CustomerReviews = lazyWithReload(() => import("@/components/customer-reviews").then(m => ({ default: m.CustomerReviews })), "@/components/customer-reviews#CustomerReviews");

// Loading fallback for lazy components
/**
 * Holds a lazy section's place at its real height, through every state.
 *
 * The reserve lives on a wrapper outside Suspense, not on the fallback, and
 * that distinction is the whole fix. Reserving only the fallback held the
 * height until the chunk arrived, then the component mounted, rendered its own
 * much shorter loading state while its data was still in flight, and the page
 * collapsed anyway — measured, `main` went 5456px, down to 3046px, back to
 * 4919px. A wrapper is mounted for all three and holds the floor.
 *
 * Heights were measured off the loaded page at 400px and 873px wide. They are
 * written as literal class strings at each call site because Tailwind's scanner
 * reads source text; assembled from a template it emits nothing at all.
 */
function LazySection({ reserve, children }: { reserve: string; children: React.ReactNode }) {
  /*
   * Mounted when it is about to be seen, not before.
   *
   * "Lazy" here only ever meant the code was split: every section still
   * mounted on the first render, so each one fetched its chunk, its Firestore
   * data and its pictures while the hero was loading. Lighthouse counted 2.3 MB
   * on the wire before the hero finished on a throttled phone — the customer
   * videos' thumbnails from the old host, the trendy cards, the full product
   * catalogue for the brand badges — which is why the hero took 7.5 seconds
   * to arrive. A section now waits until it is within a screen or so of view.
   * The reserved height is held throughout, so nothing below it moves.
   */
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  // Until the page has loaded, only a section actually on screen mounts; the
  // screen-ahead margin applies after that. With the margin from the start,
  // sections under the fold fetched their pictures while the hero, the
  // page's largest paint, was still arriving.
  const loaded = usePageLoaded();
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (!("IntersectionObserver" in window)) { setNear(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); }
    }, { rootMargin: loaded ? "600px 0px" : "0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [near, loaded]);
  return (
    <div ref={ref} className={reserve}>
      {near ? <Suspense fallback={<SectionSkeleton />}>{children}</Suspense> : <SectionSkeleton />}
    </div>
  );
}

function SectionSkeleton() {
  return (
    <div className="container mx-auto space-y-4 px-4 py-12">
      <Skeleton className="mx-auto h-10 w-64" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
import { Button } from "@/components/ui/button.tsx";
import { usePageLoaded } from "@/hooks/use-page-loaded";
import { useQuery } from "@/lib/firebase-hooks";
import { api } from "@/lib/firebase-api";
import { toast } from "sonner";
import { announcementLikelyShown, rememberAnnouncementShown, announcementLive } from "@/lib/announcement-dismissed.ts";


const HOME_ORGANIZATION_LD = ORGANIZATION_LD;

const HOME_WEBSITE_LD = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "GoSkinly",
  url: "https://goskinly.com",
  potentialAction: {
    "@type": "SearchAction",
    target: { "@type": "EntryPoint", urlTemplate: "https://goskinly.com/products?search={search_term_string}" },
    "query-input": "required name=search_term_string",
  },
};

export default function Index() {
  // The build's counts (homepage seed), the same ones its prerendered head used.
  const [HOME_META] = useState(() => homeMeta(homeSeedValue("catalogueStats") as CatalogueStats | undefined));
  const [isRequestModelOpen, setIsRequestModelOpen] = useState(false);
  const [isBugReportOpen, setIsBugReportOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isDeviceSelectorOpen, setIsDeviceSelectorOpen] = useState(false);

  // Request model form state
  const [requestBrand, setRequestBrand] = useState("");
  const [requestCategory, setRequestCategory] = useState<string>("");

  
  // Get homepage sections to render dynamically
  const homepageSections = useQuery(api.homepage.getActiveHomepageSections);
  
  // Get homepage settings to determine header height
  const homepageSettings = useQuery(api.homepage.getHomepageSettings);
  /*
   * The offset the fixed header and announcement bar need underneath them.
   *
   * `?? false` meant every cold load began at 64 and moved to 92 once the
   * settings query answered — 28px, applied to a margin above everything on
   * the page, so the whole document jumped. That was the last 0.043 of the
   * homepage's layout shift after the UGC skeleton was fixed.
   *
   * Assume what was true on the last visit instead, which the header already
   * does for the same reason. A first-ever visitor assumes the bar is on: it
   * usually is, and guessing wrong costs one 28px shift rather than one on
   * every load forever.
   */
  const announcementOn = homepageSettings !== undefined
    ? announcementLive(homepageSettings)
    : announcementLikelyShown();
  useEffect(() => {
    if (homepageSettings !== undefined) {
      rememberAnnouncementShown(announcementLive(homepageSettings));
    }
  }, [homepageSettings]);

  const headerOffset = announcementOn ? 92 : 64; // 28px announcement + 64px header
  
  // Sort sections by order for dynamic rendering
  const sortedActiveSections = homepageSections?.sort((a, b) => a.order - b.order) || [];
  
  // Helper to render section by type
  const renderSection = (section: typeof sortedActiveSections[0]) => {
    const key = section._id;

    switch (section.sectionType) {
      case "hero_slides":
        // Hero slider is critical for LCP - keep it eager.
        //
        // The page's h1 rides with it. The homepage had no h1 at all — the
        // highest-authority page on the site stated no heading, so screen
        // readers got no landmark and search engines fell back to the title
        // tag for a page we would otherwise control. Kept small and set above
        // the slider rather than hidden, because a heading worth having is one
        // a visitor can read too.
        return (
          <div key={key}>
            <h1 className="container mx-auto px-4 pt-4 text-center text-[15px] font-bold tracking-tight text-muted-foreground sm:text-base">
              Quirky skins &amp; accessories for every gadget you own
            </h1>
            <HeroSlider />
          </div>
        );

      case "models_marquee":
        return null; // Already rendered above header

      case "explore_models":
        return (
          <Fragment key={key}>
            <LazySection reserve="min-h-[208px] md:min-h-[252px]">
              <ExploreModels onRequestModelClick={() => setIsRequestModelOpen(true)} />
            </LazySection>
            {/* The latest designs, right under the search (home.json arrivals). */}
            <LazySection reserve="">
              <NewArrivalsRow />
            </LazySection>
          </Fragment>
        );

      case "category_explorer":
        // Category explorer is above the fold - keep it eager
        return <CategoryExplorer key={key} onRequestModel={handleRequestModel} />;

      case "top_picks":
        return (
          <LazySection key={key} reserve="min-h-[520px] md:min-h-[600px]">
            {/* Rows picked at build time from sales and the whole catalogue (home.json). */}
            <TopPicksRows
              {...(typeof section.config?.title === "string" && section.config.title ? { title: section.config.title } : {})}
            />
          </LazySection>
        );

      case "most_trendy":
        return (
          <Fragment key={key}>
            <LazySection reserve="min-h-[560px] md:min-h-[640px]">
              <VibeRows
                {...(typeof (section.config as any)?.title === "string" && !/^most trendy$/i.test((section.config as any).title) ? { title: (section.config as any).title } : {})}
              />
            </LazySection>
            <LazySection reserve="min-h-[560px] md:min-h-[600px]">
              <MatchingSets />
            </LazySection>
          </Fragment>
        );

      case "explore_by_brand":
        return (
          <LazySection key={key} reserve="min-h-[283px] md:min-h-[287px]">
            <ExploreByBrand
              sectionId={section._id}
              config={section.config as never}
            />
          </LazySection>
        );

      case "explore_by_gadget":
        return (
          <LazySection key={key} reserve="min-h-[508px] md:min-h-[512px]">
            <ExploreByGadget
              sectionId={section._id}
              config={section.config as never}
            />
          </LazySection>
        );

      case "why_skinly":
        // Four claims with their numbers and the page that proves each.
        return (
          <LazySection key={key} reserve="min-h-[560px] md:min-h-[400px]">
            <WhySkinlyProof />
          </LazySection>
        );

      case "feature_banner":
        // The slot of the old rotating banners: a closing device search for
        // everyone who got this far without opening a product.
        return (
          <LazySection key={key} reserve="min-h-[380px] md:min-h-[400px]">
            <ClosingSearch onRequestModelClick={() => setIsRequestModelOpen(true)} />
          </LazySection>
        );

      case "ugc_videos":
        return (
          <LazySection key={key} reserve="min-h-[520px] md:min-h-[600px]">
            <UgcVideos />
          </LazySection>
        );

      case "customer_reviews":
        // Nothing reserved: until a review is approved the section renders nothing.
        return (
          <LazySection key={key} reserve="">
            <CustomerReviews />
          </LazySection>
        );

      case "real_photos":
        // Heights measured off the loaded section at 400px and 873px wide.
        return (
          <LazySection key={key} reserve="min-h-[580px] md:min-h-[642px]">
            <RealCuts />
          </LazySection>
        );

      default:
        return null;
    }
  };


  const handleMenuClick = () => {
    setIsMobileMenuOpen(true);
  };

  const handleRequestModel = (category: string, brand: string) => {
    setRequestCategory(category);
    setRequestBrand(brand);
    setIsRequestModelOpen(true);
  };

  return (
    <>
      <Helmet>
        <title>{HOME_META.title}</title>
        <meta name="description" content={HOME_META.description} />
        <link rel="canonical" href="https://goskinly.com/" />
        <meta property="og:type" content="website" />
        <meta property="og:title" content={HOME_META.title} />
        <meta property="og:description" content={HOME_META.description} />
        <meta property="og:url" content="https://goskinly.com/" />
        <meta property="og:site_name" content="GoSkinly" />
        {/* Same objects scripts/prerender.mjs writes into the homepage HTML.
            Helmet replaces the prerendered tags when it mounts, so anything
            not repeated here disappears from the page Google renders. */}
        <script type="application/ld+json">{JSON.stringify(HOME_ORGANIZATION_LD)}</script>
        <script type="application/ld+json">{JSON.stringify(HOME_WEBSITE_LD)}</script>
        <script type="application/ld+json">{JSON.stringify(HOME_FAQ_LD)}</script>
      </Helmet>

      {/* Announcement Bar */}
      <AnnouncementBar />

      {/* Mobile Header */}
      <MobileHeader 
        onMenuClick={handleMenuClick}
        onRequestModelClick={() => setIsRequestModelOpen(true)}
      />

      {/* Models Marquee - below header */}
      {/* Padding, not margin. A top margin on this wrapper collapses straight
          out through `body`, so `body` itself is what moves — which is why the
          shift was recorded against BODY and why it counted the whole document
          as displaced. Padding creates the same gap without collapsing. */}
      <div style={{ paddingTop: `${headerOffset}px` }}>
        <Suspense fallback={<div className="h-[72px]" />}>
          <ModelsMarquee />
        </Suspense>
      </div>

      {/* Main Content */}
      <main className="halftone min-h-screen">
        {/* Dynamically render sections based on layout manager order */}
        {sortedActiveSections.map((section) => renderSection(section))}

        {/* The same questions as the FAQPage markup above (HOME_FAQS): answer
            engines quote these, and the markup must match what is shown. */}
        <section className="container mx-auto max-w-3xl px-4 py-12" aria-labelledby="home-faq">
          <h2 id="home-faq" className="text-2xl font-extrabold tracking-tight">Questions people ask</h2>
          <div className="mt-4 divide-y-2 divide-ink/10 rounded-2xl border-2 border-ink bg-card">
            {HOME_FAQS.map((f) => (
              <details key={f.question} className="group px-4 py-3">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-bold">
                  {f.question}
                  <span className="text-xl leading-none text-brand transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{f.answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      {/* Footer */}
      <Suspense fallback={<div className="h-32" />}>
        <SiteFooter />
      </Suspense>

      {/* Mobile Navigation Sheet */}
      <Suspense fallback={null}>
        <MobileNav
          open={isMobileMenuOpen}
          onOpenChange={setIsMobileMenuOpen}
          onGadgetSelectorClick={() => setIsDeviceSelectorOpen(true)}
          onPhoneSelectorClick={() => setIsDeviceSelectorOpen(true)}
        />
      </Suspense>

      {/* Device Selector Dialog */}
      <DeviceSelectorDialog 
        open={isDeviceSelectorOpen}
        onOpenChange={setIsDeviceSelectorOpen}
      />

      {/* Request Model Dialog */}
      <RequestModelDialog
        open={isRequestModelOpen}
        onOpenChange={setIsRequestModelOpen}
        initialCategory={requestCategory}
        initialBrand={requestBrand}
      />

      {/* Bug Report Modal */}
      <Suspense fallback={null}>
        <BugReportModal
          open={isBugReportOpen}
          onOpenChange={setIsBugReportOpen}
        />
      </Suspense>
    </>
  );
}
