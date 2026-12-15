import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { SearchPicker } from "../orders/_components/SearchPicker.tsx";
import type { DesignStock, Shelf } from "./use-design-stock.ts";
import type { Links, Unknown } from "./files.ts";
import { fail } from "./common.tsx";

const plain = (s: string) => s.toLowerCase().replace(/^3d\s+/, "").replace(/[^a-z0-9]/g, "");

/**
 * "What is this SKU?": Meesho has listings whose SKU is only a number. One
 * answer covers every listing with the same product name; it is remembered.
 */
export function LinkSku({ unknown, shelf, onLink }: { unknown: Unknown; shelf: Shelf; onLink: (l: Links) => Promise<void> }) {
  const one = unknown.skus.length === 1;
  // A design of the same name is only offered: the admin still presses Link.
  const same = (shelf.list || []).filter((d) => plain(d.name) && plain(d.name) === plain(unknown.title));
  const [pick, setPick] = useState<DesignStock | null>(null);
  const design = pick || (same.length === 1 ? same[0] : null);
  const [device, setDevice] = useState(one ? unknown.skus[0].device : "");
  const [busy, setBusy] = useState(false);
  const link = async (code: string) => {
    setBusy(true);
    try {
      await onLink(Object.fromEntries(unknown.skus.map((s) => [s.sku, [code, code === "-" ? "" : one ? device.trim() : s.device]])) as Links);
      toast.success(one ? "SKU linked" : `${unknown.skus.length} SKUs linked`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-amber-950">
      <div>
        <p className="font-bold">{one ? <>What is SKU <span className="break-all font-mono">{unknown.skus[0].sku}</span>?</> : `${unknown.skus.length} SKUs are only numbers. What are they?`}</p>
        {unknown.title && <p className="text-sm">On Meesho: <b>{unknown.title}</b></p>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="[&_button]:h-11 [&_button]:bg-white">
          <SearchPicker<DesignStock> rows={shelf.list || undefined} value={design ? `${design.code} · ${design.name}` : ""} onPick={setPick}
            label={(d) => `${d.code} · ${d.name}`} sub={(d) => d.finish} full={(d) => `${d.code} ${d.key} ${d.name} ${d.finish}`} placeholder="Choose the design" searchPlaceholder="Code or name, e.g. M-127" />
        </div>
        {one && <Input value={device} onChange={(e) => setDevice(e.target.value)} placeholder="Phone, e.g. Realme C65" aria-label="Phone model" className="h-11 bg-white" />}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="h-11" disabled={busy || !design} onClick={() => design && void link(design.code)}>{one ? "Link it" : `Link all ${unknown.skus.length}`}</Button>
        <Button className="h-11 bg-white" variant="outline" disabled={busy} onClick={() => void link("-")}>Not a phone skin</Button>
      </div>
    </div>
  );
}
