import type { ReactNode } from "react";
import { Photo } from "./common.tsx";
import { parseSku, type Sale } from "./files.ts";
import type { Look } from "./scan-index.ts";
import type { Shelf } from "./use-design-stock.ts";
import { tidyCode } from "./use-stock-file.ts";

/** What the label says of the order, in one line. */
export function saleText(sale?: Sale | null): string {
  if (!sale) return "";
  const on = sale.on ? new Date(`${sale.on}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "";
  return [on && `Ordered ${on}`, sale.amount > 0 && `₹${sale.amount.toLocaleString("en-IN")}`, sale.pay === "cod" ? "COD" : sale.pay === "prepaid" ? "Prepaid" : ""].filter(Boolean).join(" · ");
}

/** One product on a label: photo, design, phone and SKU. Until the server has worked it out (`look`), the SKU and the shelf say it. */
export function LabelProduct({ sku, qty, look, shelf, children }: { sku: string; qty: number; look?: Look | null; shelf: Shelf; children?: ReactNode }) {
  const p = parseSku(sku);
  const code = look?.design || p?.design || "";
  const stock = shelf.byKey.get(tidyCode(code) || code);
  const name = look?.name || stock?.name || "";
  const phone = look?.model ? `${look.brand} ${look.model}`.replace(/^(\S+) \1 /i, "$1 ") : p && p.device !== "?" ? p.device.replace(/-/g, " ") : "";
  return (
    <div className="flex gap-3">
      <Photo src={look?.image || stock?.image} className="size-16" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold">{[name || code || "Not one of our skins", phone].filter(Boolean).join(" · ")}{qty > 1 && <span className="ml-2 rounded bg-foreground px-1.5 py-0.5 text-background">× {qty}</span>}</p>
        <p className="break-all font-mono text-xs">{sku}</p>
        {children}
      </div>
    </div>
  );
}
