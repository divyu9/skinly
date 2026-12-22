import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { AnnouncementBar } from "@/components/announcement-bar.tsx";
import { MobileHeader } from "@/components/mobile-header.tsx";
import { MobileNav } from "@/components/mobile-nav.tsx";
import { SiteFooter } from "@/components/site-footer.tsx";
import { NewArrivalsGrid } from "@/components/home/home-rows.tsx";

/**
 * /new-arrivals: every design listed in the last weeks, one card each, newest
 * first. Where the homepage posters lead. The list is picked at build time
 * (scripts/prerender.mjs homeRows → home.json arrivals).
 */
export default function NewArrivalsPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>New Arrivals: Latest Phone Skin Designs | GoSkinly</title>
        <meta name="description" content="The newest GoSkinly phone skins: fresh Matte and 3D textured designs, cut for your exact phone model. See what just landed." />
        <link rel="canonical" href="https://goskinly.com/new-arrivals" />
      </Helmet>
      <AnnouncementBar />
      <MobileHeader onMenuClick={() => setMenuOpen(true)} />
      <MobileNav open={menuOpen} onOpenChange={setMenuOpen} />
      <main className="container mx-auto px-4 pb-16 pt-28">
        <h1 className="text-3xl font-extrabold tracking-tight md:text-5xl">New arrivals</h1>
        <p className="mb-8 mt-3 text-muted-foreground md:text-lg">Fresh designs, just landed. Pick one, choose your phone, and we cut it to fit.</p>
        <NewArrivalsGrid />
      </main>
      <SiteFooter />
    </div>
  );
}
