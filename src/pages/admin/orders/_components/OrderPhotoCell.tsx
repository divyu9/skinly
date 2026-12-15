import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { ImageOffIcon } from "lucide-react";
import { db } from "@/lib/firebase-db";
import { sizedImage } from "@/lib/image-cdn";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog.tsx";

/**
 * Orders list › Photo: what was ordered, on the row itself, in every tab.
 * A click opens every item of the order large.
 *
 * The order keeps the picture the cart showed. Some of those files have since
 * been remade and 404, so then (and only then) the product's picture of today
 * is read, once per product for the visit: the list can hold hundreds of rows.
 */
type Item = {
  productId?: string; productTitle?: string; productImage?: string; variant?: string; sku?: string;
  phoneBrand?: string; phoneModel?: string; lensModel?: string; quantity?: number;
};

const liveImages = new Map<string, Promise<string>>();
function liveImage(productId: string): Promise<string> {
  let p = liveImages.get(productId);
  if (!p) {
    p = getDoc(doc(db, "products", productId)).then((snap) => {
      const images: any[] = (snap.data() as any)?.images || [];
      return String(images.map((x) => (typeof x === "string" ? x : x?.url)).find(Boolean) || "");
    }).catch(() => "");
    liveImages.set(productId, p);
  }
  return p;
}

function ItemPhoto({ item, width, className }: { item: Item; width: number; className: string }) {
  const own = item.productImage || "";
  // 0: the order's picture at this size · 1: its original file · 2: the product's picture today · 3: none
  const [step, setStep] = useState(own ? 0 : 2);
  const [live, setLive] = useState("");
  useEffect(() => {
    if (step !== 2) return;
    let alive = true;
    void (item.productId ? liveImage(item.productId) : Promise.resolve("")).then((url) => {
      if (!alive) return;
      if (url) setLive(url); else setStep(3);
    });
    return () => { alive = false; };
  }, [step, item.productId]);

  const src = step === 0 ? sizedImage(own, width) : step === 1 ? own : step === 2 ? live : "";
  if (step === 3) {
    return <span className={`${className} grid place-items-center bg-muted`}><ImageOffIcon className="size-4 text-muted-foreground" /></span>;
  }
  if (!src) return <span className={`${className} block bg-muted`} />;
  return (
    <img key={src} src={src} alt={item.productTitle || ""} loading="lazy" decoding="async" className={`${className} bg-muted`}
      onError={() => setStep((s) => (s === 0 && sizedImage(own, width) === own ? 2 : s + 1))} />
  );
}

export function OrderPhotoCell({ items: raw, orderNumber }: { items?: Item[]; orderNumber: string }) {
  const [open, setOpen] = useState(false);
  const items = Array.isArray(raw) ? raw : [];
  if (!items.length) {
    return <span className="grid size-14 place-items-center rounded-lg border bg-muted" title="No items recorded"><ImageOffIcon className="size-4 text-muted-foreground" /></span>;
  }
  const many = items.length > 1;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} title="See the photo large" aria-label={`Photo of order ${orderNumber}`}
        className="relative block size-14 cursor-zoom-in rounded-lg border transition-shadow hover:ring-2 hover:ring-brand">
        <ItemPhoto item={items[0]} width={240} className="size-full rounded-lg object-contain" />
        {many && (
          <span className="absolute -right-1.5 -top-1.5 rounded-full bg-ink px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">+{items.length - 1}</span>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={`max-h-[94vh] overflow-y-auto ${many ? "max-w-5xl" : "max-w-2xl"}`}>
          <DialogHeader>
            <DialogTitle>{orderNumber}</DialogTitle>
            <DialogDescription>{items.length} item{many ? "s" : ""}</DialogDescription>
          </DialogHeader>
          {open && (
            <div className={many ? "grid gap-6 sm:grid-cols-2" : ""}>
              {items.map((item, i) => (
                <figure key={i}>
                  <ItemPhoto item={item} width={960} className={`w-full rounded-xl object-contain ${many ? "h-[56vh]" : "h-[70vh]"}`} />
                  <figcaption className="mt-2 text-sm">
                    <span className="font-semibold">{item.productTitle || "Item"}</span>
                    <span className="block text-muted-foreground">
                      {[
                        [item.phoneBrand, item.phoneModel].filter(Boolean).join(" "), item.lensModel,
                        /^default title$/i.test(item.variant || "") ? "" : item.variant, item.sku, `Qty ${Number(item.quantity) || 1}`,
                      ].filter(Boolean).join(" · ")}
                    </span>
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
