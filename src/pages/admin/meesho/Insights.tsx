import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangleIcon, LightbulbIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { loadCatalogue } from "@/lib/catalogue.ts";
import { toast } from "sonner";
import { desk, DropZone, fail, lastSeen, Photo, when } from "./common.tsx";
import { readOrdersCsv, type MeeshoOrder } from "./files.ts";
import { countUp, withOrders, type History, type Tally } from "./count-sales.ts";
import type { ScanIndex } from "./scan-index.ts";
import type { Shelf } from "./use-design-stock.ts";
import { tidyCode } from "./use-stock-file.ts";

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const pct = (n: number) => `${Math.round(n * 100)}%`;

function Stat({ value, label, sub }: { value: ReactNode; label: string; sub?: string }) {
  return <div className="rounded-xl border-2 p-3"><p className="text-2xl font-bold tabular-nums md:text-3xl">{value}</p><p className="text-sm font-medium">{label}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>;
}

/** A ranked list: how many sold, how many came back, as bars on one scale. */
function Ranked({ rows, photo, extra }: { rows: Tally[]; photo?: (t: Tally) => string; extra?: (t: Tally) => ReactNode }) {
  const [all, setAll] = useState(false);
  const top = Math.max(1, ...rows.map((r) => r.sold));
  if (!rows.length) return <p className="py-4 text-sm text-muted-foreground">No orders in this period yet.</p>;
  return (
    <>
      <ol className="divide-y">
        {rows.slice(0, all ? 20 : 10).map((r, i) => (
          <li key={r.key} className="flex items-center gap-3 py-2.5">
            <span className="w-6 shrink-0 text-center text-sm font-bold tabular-nums text-muted-foreground">{i + 1}</span>
            {photo && <Photo src={photo(r)} className="size-12" />}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2"><p className="min-w-0 text-sm"><b>{r.title}</b>{r.sub && <span className="text-muted-foreground"> {r.sub}</span>}</p><b className="shrink-0 text-lg tabular-nums">{r.sold}</b></div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-brand" style={{ width: `${(r.sold / top) * 100}%` }} /></div>
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">{r.back > 0 && <span className={r.sold >= 5 && r.back / r.sold >= 0.3 ? "font-semibold text-red-700" : ""}>{r.back} came back{r.sold >= 5 ? ` (${pct(r.back / r.sold)})` : ""}</span>}{extra?.(r)}</div>
            </div>
          </li>
        ))}
      </ol>
      {rows.length > 10 && <Button variant="outline" className="mt-2 h-11 w-full" onClick={() => setAll(!all)}>{all ? "Show top 10" : "Show top 20"}</Button>}
    </>
  );
}

/** What Meesho's labels and returns say about what to make, restock and fix. Worked out here from the page's own copy. */
export function Insights({ index, shelf }: { index: ScanIndex; shelf: Shelf }) {
  const [days, setDays] = useState<7 | 30 | 60 | 0>(30);
  const [history, setHistory] = useState<History | null>(() => lastSeen.get("orders") || null);
  const [busy, setBusy] = useState(false);
  const readHistory = useCallback(async () => {
    let r = await desk("orders");
    for (let i = 0; r.more && i < 10; i++) r = await desk("orders");
    lastSeen.set("orders", r); setHistory(r);
  }, []);
  useEffect(() => { void readHistory().catch(fail); }, [readHistory]);
  const addOrders = async (files: File[]) => {
    setBusy(true);
    try {
      const read = await Promise.all(files.map(async (f) => ({ at: f.lastModified, orders: await readOrdersCsv(f) })));
      // The newest file last: its statuses are the ones that stay.
      const all = new Map<string, MeeshoOrder>();
      for (const r of read.sort((a, b) => a.at - b.at)) for (const o of r.orders) all.set(o.orderNo, o);
      if (!all.size) throw new Error("There are no orders in these files");
      const list = [...all.values()];
      let added = 0, updated = 0;
      for (let i = 0; i < list.length; i += 5000) { const r = await desk("saveOrders", { orders: list.slice(i, i + 5000) }); added += r.added; updated += r.updated; }
      await readHistory();
      toast.success(`${added} new orders added${updated ? `, ${updated} brought up to date` : ""}`);
      setDays(0);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const [pictures, setPictures] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    void loadCatalogue().then((c) => {
      const m = new Map<string, string>();
      for (const p of c?.products || []) { const k = tidyCode(p.design || ""), u = p.images?.[0]?.url; if (k && u && (!m.has(k) || p.gadgetCategory === "phone")) m.set(k, u); }
      setPictures(m);
    });
  }, []);
  // index.count and index.rev move when parcels arrive or change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const d = useMemo(() => {
    const { parcels, done } = index.all();
    const all = withOrders(parcels, history);
    const first = Math.min(Date.now(), ...all.map((p) => Date.parse(p.sale?.on || "") || p.addedAt));
    return countUp({ parcels: all, done }, days || Math.ceil((Date.now() - first) / 86400_000) + 1, shelf.byKey);
  }, [index, index.count, index.rev, days, shelf.byKey, history]);
  const dayMax = Math.max(1, ...d.daily.map((x) => x.sold));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Period">
        {([7, 30, 60] as const).map((n) => <Button key={n} variant={days === n ? "default" : "outline"} aria-pressed={days === n} className="h-11 md:h-9" onClick={() => setDays(n)}>{n} days</Button>)}
        <Button variant={days === 0 ? "default" : "outline"} aria-pressed={days === 0} className="h-11 md:h-9" onClick={() => setDays(0)}>All</Button>
      </div>
      <details className="rounded-xl border-2 p-4" open={!!history && !history.orders.length}>
        <summary className="cursor-pointer font-semibold">Meesho's orders files{history?.orders.length ? `: ${history.orders.length.toLocaleString("en-IN")} orders, last added ${when(history.at)}` : ""}</summary>
        <div className="mt-3 space-y-2">
          <DropZone accept=".csv" multiple busy={busy} onFiles={(f) => void addOrders(f)}><span className="font-semibold">Add orders files (.csv)</span></DropZone>
          <p className="text-sm text-muted-foreground">Download them on Meesho under Orders. Needed only once, for orders from before you uploaded labels here. Every label and returns list you upload since then is added by itself. An order that is already here is never counted twice, and stock is not changed.</p>
        </div>
      </details>

      {!d.sold && <p className="rounded-xl border-2 border-dashed p-5 text-sm">Sales show here once labels are uploaded in Labels and packing, or orders files are added above. Old label PDFs count too, on the day they were ordered. Returns already show below.</p>}

      {d.sold > 0 && (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat value={d.sold} label="pieces sold" sub={`${d.perDay.toFixed(1)} a day`} />
            <Stat value={rupees(d.amount)} label="sales" sub={d.orders ? `${rupees(d.amount / d.orders)} an order` : undefined} />
            <Stat value={d.sold >= 10 ? pct(d.back / d.sold) : d.back} label="came back so far" sub="recent orders can still return" />
            <Stat value={pct(d.cod.orders / Math.max(1, d.cod.orders + d.prepaid.orders))} label="are COD" sub={!d.cod.orders && !d.prepaid.orders ? "known from labels only" : d.cod.orders >= 5 && d.prepaid.orders >= 5 ? `RTO: COD ${pct(d.cod.rto / d.cod.orders)}, prepaid ${pct(d.prepaid.rto / d.prepaid.orders)}` : undefined} />
          </div>
          <Card>
            <CardHeader><CardTitle>Orders by day</CardTitle></CardHeader>
            <CardContent>
              <div className="flex h-32 items-end gap-px md:gap-1" role="img" aria-label={`Pieces sold each day, most ${dayMax}`}>
                {d.daily.map((x) => <div key={x.day} title={`${x.day}: ${x.sold}`} className="min-w-0 flex-1 rounded-t bg-brand" style={{ height: x.sold ? `${Math.max(4, (x.sold / dayMax) * 100)}%` : "2px", opacity: x.sold ? 1 : 0.25 }} />)}
              </div>
              <div className="mt-1 flex justify-between text-xs text-muted-foreground"><span>{d.daily[0]?.day}</span><span>most in a day: {dayMax}</span><span>{d.daily.at(-1)?.day}</span></div>
            </CardContent>
          </Card>
        </>
      )}

      {d.todo.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><LightbulbIcon className="size-5" /> What to do</CardTitle></CardHeader>
          <CardContent><ul className="space-y-2">{d.todo.map((t, i) => <li key={i} className={`flex gap-2 rounded-lg p-3 text-sm ${t.urgent ? "bg-red-50 text-red-900" : "bg-muted"}`}>{t.urgent && <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />}<span><b>{t.head}</b> {t.text}</span></li>)}</ul></CardContent>
        </Card>
      )}

      {d.sold > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card><CardHeader><CardTitle>Best-selling designs</CardTitle></CardHeader><CardContent>
            <Ranked rows={d.designs} photo={(t) => pictures.get(t.key) || t.image || shelf.byKey.get(t.key)?.image || ""}
              extra={(t) => { const s = shelf.byKey.get(t.key); return s ? <span className={!s.has ? "font-semibold text-red-700" : ""}>{s.has ? `${s.left} ${s.unit === "m" ? "m" : s.left === 1 ? "sheet" : "sheets"} left` : "finished"}</span> : null; }} />
          </CardContent></Card>
          <Card><CardHeader><CardTitle>Phones with most orders</CardTitle></CardHeader><CardContent><Ranked rows={d.phones} /></CardContent></Card>
        </div>
      )}

      {d.sold > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card><CardHeader><CardTitle>Listings that sold more than once</CardTitle></CardHeader><CardContent>
            {d.again.length ? <><p className="mb-2 text-sm text-muted-foreground">The same design on the same phone. Never let these show 0 on Meesho.</p><Ranked rows={d.again} /></> : <p className="text-sm text-muted-foreground">None in this period.</p>}
          </CardContent></Card>
          <Card><CardHeader><CardTitle>In stock, no Meesho order in this period: {d.unsold.length}</CardTitle></CardHeader><CardContent>
            <p className="mb-2 text-sm text-muted-foreground">Don't buy more of these yet. Most stock first.</p>
            <ul className="max-h-96 divide-y overflow-y-auto text-sm">{d.unsold.slice(0, 100).map((s) => <li key={s.key} className="flex justify-between gap-3 py-1.5"><span className="min-w-0"><b className="font-mono">{s.code}</b> {s.name}</span><span className="shrink-0 tabular-nums">{s.left} {s.unit === "m" ? "m" : s.left === 1 ? "sheet" : "sheets"}</span></li>)}</ul>
          </CardContent></Card>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Designs that come back most</CardTitle></CardHeader><CardContent><Came rows={d.backDesigns} /></CardContent></Card>
        <Card><CardHeader><CardTitle>Phones that come back most</CardTitle></CardHeader><CardContent><Came rows={d.backPhones} /></CardContent></Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card><CardHeader><CardTitle>Why customers return</CardTitle></CardHeader><CardContent>
          {d.reasons.length ? <ul className="divide-y text-sm">{d.reasons.map(([r, n]) => <li key={r} className="flex justify-between gap-3 py-2"><span>{r}</span><b className="tabular-nums">{n}</b></li>)}</ul> : <p className="text-sm text-muted-foreground">No customer returns in this period.</p>}
          <p className="mt-3 text-xs text-muted-foreground">{d.customer} customer {d.customer === 1 ? "return" : "returns"}, {d.rto} RTO. An RTO never reached the buyer, so it says nothing about the skin.</p>
        </CardContent></Card>
        {d.finishes.length > 0 && <Card><CardHeader><CardTitle>Matte or 3D</CardTitle></CardHeader><CardContent><Ranked rows={d.finishes} /></CardContent></Card>}
      </div>
    </div>
  );
}

function Came({ rows }: { rows: Tally[] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing came back in this period.</p>;
  return (
    <ol className="divide-y text-sm">
      {rows.slice(0, 10).map((r) => (
        <li key={r.key} className="flex items-baseline justify-between gap-3 py-2">
          <span className="min-w-0"><b>{r.title}</b>{r.sub && <span className="text-muted-foreground"> {r.sub}</span>}<span className="block text-xs text-muted-foreground">{[r.customer ? `${r.customer} by customers` : "", r.rto ? `${r.rto} RTO` : ""].filter(Boolean).join(", ")}</span></span>
          <span className="shrink-0 text-right"><b className="text-lg tabular-nums">{r.back}</b>{r.sold >= 5 && <span className="block text-xs text-muted-foreground">{pct(r.back / r.sold)} of {r.sold} sold</span>}</span>
        </li>
      ))}
    </ol>
  );
}
