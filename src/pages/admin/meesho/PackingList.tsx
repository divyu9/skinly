import { useEffect, useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PackageCheckIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { desk, fail, lastSeen, Photo, when } from "./common.tsx";
import { LabelProduct, saleText } from "./LabelRow.tsx";
import type { ScanIndex } from "./scan-index.ts";
import type { Shelf } from "./use-design-stock.ts";

type Parcel = {
  awb: string; page: string;
  lines: Array<{ sku: string; qty: number; orderNo: string; design: string; returned: Array<{ name: string; brand: string; model: string; image: string; awb: string; scannedAt: number }> }>;
};

/**
 * The packer's list for a day's labels: first the parcels to fill from the
 * returned pieces (repack, nothing to cut), then what to cut new.
 */
export function PackingList({ version, index, shelf }: { version: number; index: ScanIndex; shelf: Shelf }) {
  const [day, setDay] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); });
  const [parcels, setParcels] = useState<Parcel[] | null>(null);
  const [again, setAgain] = useState(0);
  const move = (n: number) => setDay((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  const today = day.toDateString() === new Date().toDateString();
  useEffect(() => {
    let alive = true;
    const key = `packing-${day.getTime()}`;
    setParcels(lastSeen.get(key) || null);
    desk("packing", { from: day.getTime(), to: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() })
      .then((r) => { lastSeen.set(key, r.parcels); if (alive) setParcels(r.parcels); }).catch((e) => { if (alive) { setParcels((p) => p || []); fail(e); } });
    return () => { alive = false; };
  }, [day, version, again]);

  const sum = useMemo(() => {
    const cut = new Map<string, number>();
    let returned = 0, fresh = 0;
    for (const p of parcels || []) for (const l of p.lines) {
      returned += l.returned.length;
      const n = l.qty - l.returned.length;
      if (n > 0) { fresh += n; const k = l.design || l.sku; cut.set(k, (cut.get(k) || 0) + n); }
    }
    return { returned, fresh, cut: [...cut].sort((a, b) => b[1] - a[1]) };
  }, [parcels]);
  const fromReturns = (parcels || []).filter((p) => p.lines.some((l) => l.returned.length));
  const rest = (parcels || []).filter((p) => !p.lines.some((l) => l.returned.length));

  // Name, phone, photo and the sale come from the page's own copy of the parcels.
  const known = (awb: string) => index.find(awb)?.parcel;
  const noSale = (parcels || []).filter((p) => { const k = known(p.awb); return k && !k.sale?.on; }).length;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>Packing list, {day.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</CardTitle>
          <div className="flex gap-1">
            <Button size="icon" variant="outline" className="size-11" aria-label="Day before" onClick={() => move(-1)}><ChevronLeftIcon className="size-4" /></Button>
            <Button size="icon" variant="outline" className="size-11" aria-label="Next day" disabled={today} onClick={() => move(1)}><ChevronRightIcon className="size-4" /></Button>
            <Button size="icon" variant="outline" className="size-11" aria-label="Refresh" onClick={() => setAgain((n) => n + 1)}><RefreshCwIcon className="size-4" /></Button>
          </div>
        </div>
        {!!parcels?.length && <p className="text-sm text-muted-foreground">Every label in this list is saved.</p>}
      </CardHeader>
      <CardContent className="space-y-5">
        {!parcels ? <Skeleton className="h-32 w-full" /> : !parcels.length ? <p className="py-6 text-center text-sm text-muted-foreground">No labels were uploaded on this day.</p> : (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border-2 p-3"><p className="text-3xl font-bold tabular-nums">{parcels.length}</p><p className="text-xs font-medium sm:text-sm">labels</p></div>
              <div className={`rounded-xl border-2 p-3 ${sum.returned ? "border-orange-500 bg-orange-100 text-orange-950" : ""}`}><p className="text-3xl font-bold tabular-nums">{sum.returned}</p><p className="text-xs font-medium sm:text-sm">from returns</p></div>
              <div className="rounded-xl border-2 p-3"><p className="text-3xl font-bold tabular-nums">{sum.fresh}</p><p className="text-xs font-medium sm:text-sm">to cut new</p></div>
            </div>

            {noSale > 0 && <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">{noSale} {noSale === 1 ? "label has" : "labels have"} no order date saved, which Insights uses. Choose the same PDF above and press Save again: no stock is taken twice.</p>}

            {fromReturns.length > 0 && (
              <section className="space-y-3">
                <h3 className="flex items-center gap-2 text-lg font-bold"><PackageCheckIcon className="size-5" /> Pack these from returns first</h3>
                {fromReturns.map((p) => (
                  <div key={p.awb} className="rounded-xl border-2 border-orange-500 bg-orange-50 p-4 text-orange-950">
                    <p className="break-all font-mono text-lg font-bold">{p.awb}</p>
                    {saleText(known(p.awb)?.sale) && <p className="text-sm font-medium">{saleText(known(p.awb)?.sale)}</p>}
                    {p.page && <p className="break-all text-xs">{p.page}</p>}
                    {p.lines.map((l, i) => (
                      <div key={i} className="mt-3 flex gap-3">
                        <Photo src={l.returned[0]?.image} className="size-20" />
                        <div className="min-w-0 text-sm">
                          {l.returned[0] && <p className="font-semibold">{l.returned[0].name}{l.returned[0].model ? ` · ${l.returned[0].brand} ${l.returned[0].model}` : ""}</p>}
                          <p className="break-all font-mono font-bold">{l.sku}</p>
                          {l.returned.map((r, n) => <p key={n} className="font-medium">Use the piece returned {when(r.scannedAt)}{r.awb ? <>, old AWB <span className="font-mono">{r.awb}</span></> : ""}</p>)}
                          {l.qty > l.returned.length && <p className="font-bold">Cut {l.qty - l.returned.length} new</p>}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </section>
            )}

            {sum.cut.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-lg font-bold">Take out for cutting</h3>
                <div className="flex flex-wrap gap-2">{sum.cut.map(([c, n]) => <span key={c} className="break-all rounded-lg border-2 px-3 py-1.5 font-mono font-bold">{c} × {n}</span>)}</div>
              </section>
            )}
            {rest.length > 0 && (
              <section>
                <h3 className="mb-1 text-lg font-bold">Cut new</h3>
                <div className="divide-y">
                  {rest.map((p) => (
                    <div key={p.awb} className="space-y-2 py-3 text-sm">
                      <p className="flex flex-wrap items-baseline gap-x-3"><span className="break-all font-mono font-bold">{p.awb}</span><span>{saleText(known(p.awb)?.sale)}</span></p>
                      {p.lines.map((l, i) => <LabelProduct key={i} sku={l.sku} qty={l.qty} look={known(p.awb)?.look?.[i]} shelf={shelf} />)}
                      {p.page && <p className="break-all text-xs text-muted-foreground">{p.page}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
