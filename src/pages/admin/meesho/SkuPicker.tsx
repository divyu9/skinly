import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { SearchPicker } from "../orders/_components/SearchPicker.tsx";
import { isNumber, listingDevice, meeshoNames, pieceKey, type SheetRow } from "./files.ts";
import type { StockFile } from "./use-stock-file.ts";
import type { Shelf } from "./use-design-stock.ts";

type Option = { sku: string; label: string; sub: string; full: string };

/**
 * "Which listing is this piece?" for one that can't be scanned: the live Meesho
 * listings, searched by design and phone ("m76 edge 50 fusion"), so the SKU is
 * always one the stock sheet has. A phone that doesn't hold the inventory file
 * gets a box to type the SKU in.
 */
export function SkuPicker({ file, shelf, busy, onPick }: { file: StockFile; shelf: Shelf; busy: boolean; onPick: (sku: string) => void }) {
  const [rows, setRows] = useState<SheetRow[] | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => { void file.rows().then(setRows).catch(() => setRows([])); }, [file.rows]);
  const options = useMemo(() => {
    if (!rows?.length) return [];
    const names = meeshoNames({ rows });
    const by = new Map<string, Option & { number: boolean }>();
    for (const r of rows) {
      const key = pieceKey(r.sku), had = by.get(key), number = isNumber(r.sku);
      // The same design on the same phone can be listed twice: one line is enough, the readable SKU first.
      if (had && (!had.number || number)) continue;
      const device = listingDevice(r), name = r.design ? names.get(r.design) || "" : "", skinly = shelf.byKey.get(r.design)?.name || "";
      by.set(key, { sku: r.sku, number, label: r.design ? `${r.design} · ${device}` : r.name || r.sku, sub: [name, skinly, r.sku].filter(Boolean).join(" · "), full: `${r.design} ${r.design.replace("-", "")} ${device} ${name} ${skinly} ${r.sku}` });
    }
    return [...by.values()];
  }, [rows, shelf.byKey]);

  if (options.length) {
    return (
      <div className="[&_button]:h-12 [&_button]:bg-white [&_button]:text-black">
        <SearchPicker<Option> rows={options} value="" onPick={(o) => onPick(o.sku)} label={(o) => o.label} sub={(o) => o.sub} full={(o) => o.full}
          placeholder={busy ? "Looking it up…" : "Choose the design and phone"} searchPlaceholder="e.g. m76 edge 50 fusion" emptyText="No Meesho listing matches." />
      </div>
    );
  }
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) onPick(typed.trim()); }}>
      <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="GS5-M-76-Motorola-Edge-50-Fusion" autoCapitalize="characters" autoCorrect="off" spellCheck={false} className="h-12 bg-white font-mono text-black" aria-label="SKU on the label" />
      <Button type="submit" variant="outline" className="h-12 bg-white text-black" disabled={busy || !typed.trim()}>Use SKU</Button>
    </form>
  );
}
