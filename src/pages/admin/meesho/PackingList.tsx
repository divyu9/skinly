import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, PackageCheckIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { byDay, DayLog } from "./DayLog.tsx";
import { desk, fail, lastSeen, Photo, when } from "./common.tsx";
import { LabelProduct, saleText } from "./LabelRow.tsx";
import type { ScanIndex } from "./scan-index.ts";
import type { Shelf } from "./use-design-stock.ts";

type Parcel = {
  awb: string; page: string; packedAt?: number; freshInstead?: number;
  lines: Array<{ sku: string; qty: number; orderNo: string; design: string; returned: Array<{ name: string; brand: string; model: string; image: string; awb: string; scannedAt: number }> }>;
};

const packedSub = (ps: Parcel[]) => {
  const back = ps.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.returned.length, 0), 0), all = ps.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.qty, 0), 0);
  return [back && `${back} from returns`, all > back && `${all - back} cut new`].filter(Boolean).join(", ");
};

/**
 * The packer's list for a day's labels: first the parcels to fill from the
 * returned pieces (repack, nothing to cut), then what to cut new. A parcel
 * marked packed leaves the list for the log below it.
 */
export function PackingList({ version, index, shelf }: { version: number; index: ScanIndex; shelf: Shelf }) {
  const [day, setDay] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); });
  const [every, setParcels] = useState<Parcel[] | null>(null);
  const [log, setLog] = useState<Parcel[] | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [busy, setBusy] = useState(false);
  const parcels = useMemo(() => every && every.filter((p) => !p.packedAt), [every]);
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

  const readLog = () => desk("packLog").then((r) => setLog(r.parcels)).catch((e) => { setLog((l) => l || []); fail(e); });
  const mark = async (awbs: string[], undo = false) => {
    setBusy(true);
    try {
      const { packedAt } = await desk("packed", { awbs, undo });
      const key = `packing-${day.getTime()}`;
      setParcels((ps) => { const next = (ps || []).map((p) => (awbs.includes(p.awb) ? { ...p, packedAt: undo ? 0 : packedAt } : p)); lastSeen.set(key, next); return next; });
      if (undo) toast.success("Back on the packing list");
      else toast.success(awbs.length === 1 ? "Packed" : `${awbs.length} packed`, { action: { label: "Undo", onClick: () => void mark(awbs, true) } });
      if (showLog) await readLog();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  /* Packed from a fresh sheet: the returned piece stays in returns (owner, 22 Dec 2026). */
  const packFresh = async (p: Parcel) => {
    const n = p.lines.reduce((m, l) => m + l.returned.length, 0);
    if (!window.confirm(`Packed ${p.awb} from a fresh sheet?\n\nThe returned ${n === 1 ? "piece stays" : `${n} pieces stay`} in returns for the next order, and ${n === 1 ? "1 sheet comes" : `${n} sheets come`} off stock.`)) return;
    setBusy(true);
    try {
      const r = await desk("packedFresh", { awb: p.awb });
      const key = `packing-${day.getTime()}`;
      setParcels((ps) => { const next = (ps || []).map((x) => (x.awb === p.awb ? { ...x, packedAt: r.packedAt, freshInstead: r.freed } : x)); lastSeen.set(key, next); return next; });
      if (r.stockError) toast.warning(r.stockError); else toast.success(r.freed ? "Packed · return kept in returns" : "Packed");
      if (showLog) void readLog();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const done = (p: Parcel) => <Button variant="outline" className="h-11 shrink-0 border-2 bg-background text-foreground" disabled={busy} aria-label={`Packed ${p.awb}`} onClick={() => void mark([p.awb])}><CheckIcon className="size-4" /> Packed</Button>;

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
        {!!parcels?.length && <p className="text-sm text-muted-foreground">Saved already. Press Packed when a parcel is done, and it moves to the log.</p>}
      </CardHeader>
      <CardContent className="space-y-5">
        {!parcels ? <Skeleton className="h-32 w-full" /> : !parcels.length ? <p className="py-6 text-center text-sm text-muted-foreground">{every?.length ? `All ${every.length} packed. The next labels you upload show here.` : "No labels were uploaded on this day."}</p> : (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border-2 p-3"><p className="text-3xl font-bold tabular-nums">{parcels.length}</p><p className="text-xs font-medium sm:text-sm">to pack</p></div>
              <div className={`rounded-xl border-2 p-3 ${sum.returned ? "border-orange-500 bg-orange-100 text-orange-950" : ""}`}><p className="text-3xl font-bold tabular-nums">{sum.returned}</p><p className="text-xs font-medium sm:text-sm">from returns</p></div>
              <div className="rounded-xl border-2 p-3"><p className="text-3xl font-bold tabular-nums">{sum.fresh}</p><p className="text-xs font-medium sm:text-sm">to cut new</p></div>
            </div>

            {noSale > 0 && <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">{noSale} {noSale === 1 ? "label has" : "labels have"} no order date saved, which Insights uses. Choose the same PDF above and press Save again: no stock is taken twice.</p>}

            {fromReturns.length > 0 && (
              <section className="space-y-3">
                <h3 className="flex items-center gap-2 text-lg font-bold"><PackageCheckIcon className="size-5" /> Pack these from returns first</h3>
                {fromReturns.map((p) => (
                  <div key={p.awb} className="rounded-xl border-2 border-orange-500 bg-orange-50 p-4 text-orange-950">
                    <div className="flex items-start justify-between gap-3"><p className="break-all font-mono text-lg font-bold">{p.awb}</p>{done(p)}</div>
                    <Button variant="ghost" className="mt-1 h-10 px-0 text-sm font-semibold text-orange-900 underline underline-offset-4 hover:bg-transparent" disabled={busy} onClick={() => void packFresh(p)}>Used a fresh sheet instead · keep the return</Button>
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
                      <div className="flex items-start justify-between gap-3"><p className="flex flex-wrap items-baseline gap-x-3"><span className="break-all font-mono font-bold">{p.awb}</span><span>{saleText(known(p.awb)?.sale)}</span></p>{done(p)}</div>
                      {p.lines.map((l, i) => <LabelProduct key={i} sku={l.sku} qty={l.qty} look={known(p.awb)?.look?.[i]} shelf={shelf} />)}
                      {p.page && <p className="break-all text-xs text-muted-foreground">{p.page}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}
            <Button className="h-12 w-full text-base" disabled={busy} onClick={() => { if (window.confirm(`Mark all ${parcels.length} as packed? They move to the packed log.`)) void mark(parcels.map((p) => p.awb)); }}><CheckIcon className="size-5" /> {busy ? "Saving…" : `All ${parcels.length} packed`}</Button>
          </>
        )}

        <div className="border-t pt-4">
          <Button variant="outline" className="h-11 w-full" aria-expanded={showLog} onClick={() => { if (!showLog) void readLog(); setShowLog(!showLog); }}>{showLog ? "Hide packed log" : "Packed log, last 30 days"}</Button>
          {showLog && (!log ? <Skeleton className="mt-3 h-24 w-full" /> : !log.length ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing is marked as packed yet.</p> : (
            <div className="mt-3">
              <DayLog days={byDay(log, (p) => p.packedAt || 0)} unit={["packet", "packets"]} sub={packedSub}>
                {(rows) => <div className="divide-y">
              {rows.map((p) => {
                const back = p.lines.reduce((n, l) => n + l.returned.length, 0), all = p.lines.reduce((n, l) => n + l.qty, 0);
                return (
                  <div key={p.awb} className="space-y-2 py-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div><p className="break-all font-mono font-bold">{p.awb}</p><p>Packed {when(p.packedAt || 0)} · {[back && `${back} from returns`, all > back && `${all - back} cut new`].filter(Boolean).join(", ")}{p.freshInstead ? ` (fresh sheet used, ${p.freshInstead} return kept)` : ""}</p></div>
                      <Button variant="ghost" className="h-11 shrink-0" disabled={busy} onClick={() => void mark([p.awb], true)}>Undo</Button>
                    </div>
                    {p.lines.map((l, i) => <LabelProduct key={i} sku={l.sku} qty={l.qty} look={known(p.awb)?.look?.[i]} shelf={shelf} />)}
                  </div>
                );
              })}
                </div>}
              </DayLog>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
