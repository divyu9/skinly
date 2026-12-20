import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ShoppingCartIcon, SmartphoneIcon, ZapIcon, ArrowRightIcon, PencilIcon, ArrowLeftRightIcon, TruckIcon } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog.tsx";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { ModelSelectorDialog } from "@/components/product/ModelSelectorDialog";
import { RequestModelDialog } from "@/components/product/RequestModelDialog";
import { CoverageSelector } from "@/components/product/CoverageSelector";
import { VariantSelector } from "@/components/product/VariantSelector";
import { LensSelector, isWithLensVariant } from "@/components/product/LensSelector.tsx";
import { SmartSetup, type SetupCartItem } from "@/pages/products/detail/_components/smart-setup.tsx";
import { CashbackLine, cashbackAmount } from "@/pages/products/detail/_components/cashback-line.tsx";
import { ShippingLine } from "@/pages/products/detail/_components/shipping-line.tsx";
import { useIsMobile } from "@/hooks/use-mobile.ts";
import { useCartActions } from "@/hooks/useCartActions";
import { useModelSelector } from "@/hooks/useModelSelector";
import { useProductRules } from "@/hooks/useProductRules";
import { useQuery } from "@/lib/firebase-hooks";
import { api } from "@/lib/firebase-api";
import { readActiveDevice, writeActiveDevice } from "@/lib/active-device";
import { brandInScope } from "@/lib/device-fit";
import { responsiveImg } from "@/lib/image-cdn";
import { loadModelPages } from "@/lib/model-pages";
import { trackProductView } from "@/lib/analytics.ts";

/**
 * Buy from a homepage card without opening the product page: pick the
 * device, coverage and finish, see the add-ons that fit it ("Complete your
 * setup", with the free gift) and the cashback, then Add to cart or Buy now.
 * A bottom sheet on phones, a dialog on wider screens. Same hooks as the
 * product page (useModelSelector, useCartActions, SmartSetup), so the cart
 * line and the upsell pricing are exactly what that page would add.
 */

const DEVICE_WORD = /\b(iphone|ipad|galaxy|samsung|pixel|oneplus|one plus|redmi|xiaomi|poco|vivo|oppo|realme|iqoo|motorola|moto|nothing|cmf)\b/i;
const stockOf = (v: any) => Number(v?.inventoryQuantity ?? v?.inventory_quantity ?? 0);

/**
 * `fixedDevice`: the model page's buy box (src/pages/seo/_components/model-buy-box.tsx)
 * already knows the phone, so the device is set and cannot be changed here.
 * `hideThumb`: that box shows the big photo itself.
 */
export function QuickBuyBody({ slug, onDone, fixedDevice, hideThumb = false }: {
  slug: string; onDone: () => void; fixedDevice?: { brand: string; model: string }; hideThumb?: boolean;
}) {
  const live = useQuery(api.products.getProductBySlug, { slug }) as any;
  // In the model page's buy box the design changes in place: keep showing the
  // last one until the next arrives instead of a skeleton that jumps the page.
  const lastRef = useRef<any>(undefined);
  if (live !== undefined) lastRef.current = live;
  const product = live === undefined && fixedDevice ? lastRef.current : live;
  const gadgetTypes = useQuery(api.gadgetTypes.list, {}) as Array<{ _id: string; name?: string }> | undefined;
  const cashbackInfo = useQuery(api.cashbackHelpers.getProductCashbackInfo, product?._id ? { productId: product._id } : "skip");

  // The same fallback as the product page: 160 older skins carry only gadgetTypeId.
  const deviceCategory = useMemo(() => {
    const own = String(product?.gadgetCategory || "").trim();
    if (own) return own;
    const id = String(product?.gadgetTypeId || "").trim();
    return String((id && (gadgetTypes || []).find((g) => g._id === id)?.name) || "").trim() || "phone";
  }, [product?.gadgetCategory, product?.gadgetTypeId, gadgetTypes]);
  const forRules = useMemo(() => (product ? { ...product, gadgetCategory: deviceCategory } : product), [product, deviceCategory]);
  const { needsDeviceSelector, isSkinProduct, isPhoneSkin } = useProductRules(forRules);

  // Start on the shopper's saved device when this skin fits it.
  const [device, setDevice] = useState<{ brand: string; model: string } | null>(fixedDevice || null);
  useEffect(() => {
    if (fixedDevice || !product || product.productCategory !== "skin") return;
    const d = readActiveDevice();
    if (d && d.isConfirmed !== false && (d.category || "phone") === deviceCategory && brandInScope(product, d.brand)) {
      setDevice((cur) => cur || { brand: d.brand, model: d.model });
    }
  }, [product?._id, deviceCategory]); // eslint-disable-line react-hooks/exhaustive-deps

  const navigate = useNavigate();
  const onSelect = useCallback((model: string, brand: string) => {
    writeActiveDevice(brand, model, deviceCategory);
    // On a model page the phone is the page: another phone opens that phone's
    // own page on this design (scripts/prerender.mjs writes the index), or this
    // design's product page cut for it when the phone has no page.
    if (fixedDevice && product?.slug) {
      const slug = product.slug;
      loadModelPages()
        .then(({ pages }) => {
          const page = pages[`${brand}|${model}`];
          navigate(page
            ? `/${page}?${new URLSearchParams({ design: slug })}`
            : `/products/${slug}?${new URLSearchParams({ brand, model })}`);
        });
      return;
    }
    setDevice({ brand, model });
  }, [deviceCategory, fixedDevice, product?.slug, navigate]);

  const selector = useModelSelector(deviceCategory, {
    modelBrands: product?.modelBrands, modelBrandsExclude: product?.modelBrandsExclude,
  }, {
    slug: product?.slug, title: product?.title, listingKind: product?.listingKind,
    designImageUrl: product?.designImageUrl, gadgetCategory: product?.gadgetCategory,
  }, { onSelect });

  // Open on a variant that can be bought, as the product page does.
  const [variant, setVariant] = useState(0);
  const [coverage, setCoverage] = useState<"only_back" | "full_body_wrap">("full_body_wrap");
  useEffect(() => {
    const vs = product?.variants;
    if (!Array.isArray(vs) || !vs.length) return;
    let i = vs.findIndex((v: any) => Number(v.price) > 0 && stockOf(v) > 0);
    if (i === -1) i = vs.findIndex((v: any) => Number(v.price) > 0);
    setVariant(Math.max(0, i));
    trackProductView(product._id, product.title, Number(vs[Math.max(0, i)]?.price) || 0);
  }, [product?._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const isTranzy = /tranzy/i.test(String(product?.title || "")) || String(product?.finishType || "").toLowerCase() === "transparent";
  const [extras, setExtras] = useState<SetupCartItem[]>([]);
  const [resetKey, setResetKey] = useState(0);
  const needsDevice = isSkinProduct && needsDeviceSelector;

  // A camera skin's "With Lens" finish is cut for one lens, asked here as on
  // the product page: without it order #4169 was paid with no lens on it.
  const needsLens = deviceCategory === "camera" && isWithLensVariant(product?.variants?.[variant]?.title);
  const lensBrand = device?.brand || String(product?.brandName || product?.listingKind || "").replace(/\s*cameras?$/i, "").trim();
  const [lensModel, setLensModel] = useState("");
  useEffect(() => { setLensModel(""); }, [lensBrand]);

  const { isAdding, isBuyingNow, handleAddToCart, handleBuyNow } = useCartActions({
    product,
    selectedVariant: variant,
    displayImage: product?.images?.[0]?.url || "",
    phoneModel: device?.model,
    phoneBrand: device?.brand,
    coverage: isPhoneSkin ? (isTranzy ? "only_back" : coverage) : undefined,
    requiresDeviceSelection: needsDevice,
    requiresLens: needsLens,
    lensModel,
    extras,
    onAdded: () => setResetKey((n) => n + 1),
    // So the dashboard can count what the model page's buy box sells.
    addedFrom: fixedDevice ? "buy_box" : "quick_buy",
  });

  if (product === undefined) {
    return (
      <div className="space-y-3 p-1">
        <div className="flex gap-3"><Skeleton className="size-20 rounded-xl" /><div className="flex-1 space-y-2"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-6 w-20" /></div></div>
        <Skeleton className="h-14 w-full rounded-2xl" />
        <Skeleton className="h-12 w-full rounded-2xl" />
      </div>
    );
  }
  if (!product) {
    return <p className="p-4 text-center text-sm text-muted-foreground">This product is no longer available.</p>;
  }

  const v = product.variants?.[variant];
  const price = Number(v?.price) || 0;
  const mrp = Number(v?.compareAtPrice) || 0;
  const off = mrp > price && price > 0 ? Math.round(((mrp - price) / mrp) * 100) : 0;
  const inStock = stockOf(v) > 0;
  const variantLabel = isSkinProduct
    ? "Select Finish"
    : (product.variants ?? []).some((x: any) => DEVICE_WORD.test(String(x?.title ?? ""))) ? "Select Your Model" : "Select Option";
  const fullHref = device && isSkinProduct
    ? `/products/${product.slug}?${new URLSearchParams({ brand: device.brand, model: device.model })}`
    : `/products/${product.slug}`;
  const busy = isAdding || isBuyingNow;
  // Same rule as the product cards: Google sees the clean product URL; a click carries the phone.
  const cleanHref = product ? `/products/${product.slug}` : fullHref;
  const openFull = (e: React.MouseEvent) => {
    onDone();
    if (fullHref === cleanHref || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(fullHref);
  };

  return (
    <div className="space-y-4">
      {/* What it is */}
      <div className="flex gap-3">
        {!hideThumb && product.images?.[0]?.url && (
          <img {...responsiveImg(product.images[0].url, [160, 240], "96px")} alt={product.title} width={96} height={96}
            className="size-24 shrink-0 rounded-xl border-2 border-ink/15 object-cover" />
        )}
        <div className="min-w-0 flex-1">
          {/* Two lines reserved, so a one-line title does not pull the price up and back on the next design. */}
          <h2 className="line-clamp-2 min-h-[2.75em] text-[15px] font-bold leading-snug">{product.title}</h2>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-xl font-extrabold text-brand">₹{price.toLocaleString("en-IN")}</span>
            {off > 0 && (
              <>
                <span className="text-sm text-muted-foreground line-through">₹{mrp.toLocaleString("en-IN")}</span>
                <span className="rounded-full border-2 border-ink bg-sunny px-1.5 py-0.5 text-[10px] font-extrabold text-ink">{off}% OFF</span>
              </>
            )}
          </div>
          <Link to={cleanHref} onClick={openFull} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
            View full details <ArrowRightIcon className="size-3" />
          </Link>
        </div>
      </div>

      {fixedDevice ? (
        /*
         * The model page's buy box swaps designs in place, and only some carry
         * coins: the box appearing and vanishing moved everything below it by
         * 95px. The slot keeps its height; without coins it says how delivery works.
         */
        <div className="min-h-[95px]">
          {cashbackInfo === undefined ? null : cashbackAmount(cashbackInfo as any, price) > 0 ? (
            <CashbackLine info={cashbackInfo as any} price={price} />
          ) : (
            <div className="mt-3 flex items-center gap-3 rounded-2xl border-2 border-ink/15 bg-card px-3 py-2.5">
              <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border-2 border-ink/20 bg-muted">
                <TruckIcon className="size-5 text-ink" strokeWidth={2.2} />
              </span>
              <div className="min-w-0 text-[13px] leading-snug">
                <p className="font-extrabold">Made to order, ships in 2–3 days</p>
                <p className="mt-1 text-[12px] font-semibold text-foreground/80">Delivered across India in 4–6 days</p>
              </div>
            </div>
          )}
        </div>
      ) : (
        <CashbackLine info={cashbackInfo as any} price={price} />
      )}
      <ShippingLine price={price} />

      {/* Device */}
      {needsDevice && (
        device && fixedDevice ? (
          <div className="flex w-full items-center gap-3 rounded-2xl border-2 border-ink bg-card p-3">
            <SmartphoneIcon className="size-5 shrink-0 text-brand" />
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Cutting for</span>
              <span className="block text-sm font-extrabold leading-tight">{device.brand} {device.model}</span>
            </span>
            <button type="button" onClick={selector.openSelector} aria-label="Change model" title="Change model"
              className="sticker sticker-press inline-flex size-10 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-sunny text-ink">
              <ArrowLeftRightIcon className="size-5" strokeWidth={2.5} />
            </button>
          </div>
        ) : device ? (
          <button type="button" onClick={selector.openSelector}
            className="flex w-full items-center gap-3 rounded-2xl border-2 border-ink/15 bg-card p-3 text-left hover:border-ink">
            <SmartphoneIcon className="size-5 shrink-0 text-brand" />
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] text-muted-foreground">Cutting for</span>
              <span className="block truncate text-sm font-bold">{device.brand} {device.model}</span>
            </span>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-brand"><PencilIcon className="size-3" /> Change</span>
          </button>
        ) : (
          <Button size="lg" onClick={selector.openSelector}
            className="sticker sticker-press h-12 w-full rounded-2xl bg-brand text-base font-bold text-brand-foreground hover:bg-brand/90">
            <SmartphoneIcon className="mr-2 size-5" /> Select your device
          </Button>
        )
      )}

      {needsDevice && device && isPhoneSkin && (isTranzy ? (
        <p className="rounded-xl border-2 border-ink/10 bg-card px-3 py-2 text-xs text-muted-foreground">
          <b className="text-foreground">Coverage: Only Back.</b> Tranzy skins are clear, so they are cut for the back panel.
        </p>
      ) : (
        <CoverageSelector selectedCoverage={coverage} onCoverageChange={setCoverage} />
      ))}

      {product.variants?.length > 1 && (
        <VariantSelector variants={product.variants} selectedVariant={variant} onVariantChange={setVariant} label={variantLabel} />
      )}

      {needsLens && (!needsDevice || device) && (
        <LensSelector brand={lensBrand} value={lensModel} onChange={setLensModel} />
      )}

      {/* Add-ons that fit the device, and the free gift — as on the product page. */}
      {inStock && isSkinProduct && device && (
        <SmartSetup
          productId={product._id}
          device={{ brand: device.brand, model: device.model, category: deviceCategory }}
          onChange={setExtras}
          resetKey={resetKey}
        />
      )}

      {!inStock ? (
        <Button asChild size="lg" variant="outline" className="h-12 w-full rounded-2xl border-ink font-bold">
          <Link to={cleanHref} onClick={openFull}>Out of stock — get notified</Link>
        </Button>
      ) : needsDevice && !device ? null : (
        <div className="flex gap-2.5">
          <Button variant="outline" size="lg" disabled={busy}
            onClick={async () => { await handleAddToCart(); if (!needsLens || lensModel.trim()) onDone(); }}
            className="sticker sticker-press h-12 flex-1 rounded-2xl border-ink text-[15px] font-bold">
            <ShoppingCartIcon className="mr-1.5 size-5" />
            {isAdding ? "Adding..." : extras.length ? `Add ${extras.length + 1}` : "Add to Cart"}
          </Button>
          <Button size="lg" disabled={busy} onClick={handleBuyNow}
            className="sticker sticker-press h-12 flex-[1.3] rounded-2xl bg-brand text-[15px] font-bold text-brand-foreground hover:bg-brand/90">
            <ZapIcon className="mr-1.5 size-5" />
            {isBuyingNow ? "Processing..." : "Buy Now"}
          </Button>
        </div>
      )}

      <ModelSelectorDialog
        open={selector.selectorState.dialogOpen}
        onOpenChange={(o: boolean) => !o && selector.closeSelector()}
        selectedBrand={selector.selectorState.selectedBrand}
        searchQuery={selector.selectorState.searchQuery}
        modelsByBrand={selector.modelsByBrand}
        filteredModels={selector.filteredModels}
        sameBodyModels={selector.sameBodyModels}
        deviceCategory={deviceCategory}
        onBrandSelect={selector.selectBrand}
        onSearchChange={selector.setSearchQuery}
        onModelSelect={selector.handleModelSelect}
        onBackToBrands={selector.goBackToBrands}
        onRequestModel={() => { selector.closeSelector(); selector.openRequestForm(); }}
      />
      <RequestModelDialog
        open={selector.requestState.dialogOpen}
        onOpenChange={(o: boolean) => !o && selector.resetRequestForm()}
        allBrands={selector.allBrands}
        formState={selector.requestState}
        similarModels={selector.similarModels}
        onUpdateForm={selector.updateRequestForm}
        onSubmit={selector.handleSubmitRequest}
        onClose={selector.resetRequestForm}
        onPickSimilar={selector.pickSimilar}
      />
    </div>
  );
}

export default function QuickBuy({ slug, title, open, onOpenChange }: { slug: string; title: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const mobile = useIsMobile();
  const done = () => onOpenChange(false);
  if (mobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="bottom" className="max-h-[88dvh] overflow-y-auto rounded-t-3xl border-t-2 border-ink px-4 pb-[calc(env(safe-area-inset-bottom)+16px)] pt-5">
          <SheetTitle className="sr-only">Buy {title}</SheetTitle>
          <SheetDescription className="sr-only">Choose your device and add to cart</SheetDescription>
          <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-muted" aria-hidden />
          {open && <QuickBuyBody slug={slug} onDone={done} />}
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] max-w-md overflow-y-auto rounded-3xl border-2 border-ink">
        <DialogTitle className="sr-only">Buy {title}</DialogTitle>
        <DialogDescription className="sr-only">Choose your device and add to cart</DialogDescription>
        {open && <QuickBuyBody slug={slug} onDone={done} />}
      </DialogContent>
    </Dialog>
  );
}
