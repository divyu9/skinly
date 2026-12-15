import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { toast } from "sonner";
import { SearchIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog.tsx";
import { Input } from "@/components/ui/input.tsx";
import { sizedImage } from "@/lib/image-cdn";
import { desk, DropZone, fail, lastSeen, Photo, when } from "./common.tsx";
import { readName, readReturnsCsv, rowDesign, type Ret } from "./files.ts";
import type { StockFile } from "./use-stock-file.ts";
import type { Shelf } from "./use-design-stock.ts";
import { returnKey, type ScanIndex } from "./scan-index.ts";
import type { OnSave } from "./ScanReturn.tsx";

type Item = { name: string; design: string; finish: string; brand: string; model: string; image: string };
type Row = Ret & { item: Item | null; sku: string; awb: string; orderNo: string; skus: string[]; scanned: Mark | null };
export type Mark = { at: number; good: number; damaged: number; how?: string };
const result = (r: Row) => (!r.scanned ? "" : r.scanned.how ? (r.scanned.how === "thrown" ? "Thrown away" : "Sent again") : [r.scanned.good ? (r.scanned.good > 1 ? `${r.scanned.good} good` : "Good") : "", r.scanned.damaged ? (r.scanned.damaged > 1 ? `${r.scanned.damaged} damaged` : "Damaged") : ""].filter(Boolean).join(", "));
const typeOf = (r: Row) => (r.type === "customer" ? "Customer return" : r.type === "rto" ? "RTO" : "");
const time = (s: string) => Date.parse(s) || 0;

/**
 * Meesho's own list of returns (a CSV, uploaded here) against what was
 * scanned: a parcel Meesho calls delivered that nobody has scanned is missing.
 */
export function Expected({ version, file, shelf, index, settings, marks, onMark, onSave, onHere }: {
  version: unknown; file: StockFile; shelf: Shelf; index: ScanIndex; settings: { clearanceOn: boolean; priceMatte: number; price3d: number };
  /** Done on this page a moment ago; the server's list catches up. */
  marks: Record<string, Mark | null>; onMark: (awb: string, m: Mark | null) => void; onSave: OnSave; onHere: (awb: string) => void;
}) {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => { void file.productNames().then(setNames).catch(() => {}); }, [file.productNames]);
  const [q, setQ] = useState("");
  const [type, setType] = useState<"all" | "customer" | "rto">("all");
  const [zoom, setZoom] = useState<Row | null>(null);
  // MacBook lids and cases aren't phone skins: the design's own picture, where there is one.
  const look = (r: Row) => {
    const shelved = shelf.byKey.get(rowDesign(r.sku));
    const m = names.get(r.sku) || "";
    return {
      image: r.item?.image || shelved?.image || "", skinly: r.item?.name || shelved?.name || "",
      meesho: r.item?.design && m ? readName(m).title : m, code: r.item?.design || shelved?.code || "",
      phone: [r.item?.brand, r.item?.model].filter(Boolean).join(" "),
    };
  };
  const [read, setRows] = useState<Row[]>(() => lastSeen.get("expected") || []);
  const [show, setShow] = useState<"left" | "done" | "coming">("left");
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const upload = async (files: File[]) => {
    setBusy(true);
    try {
      if (files.some((f) => !/\.csv$/i.test(f.name))) throw new Error("Choose the returns list as a .csv file. Label PDFs go in Labels and packing.");
      let added = 0, already = 0;
      for (const f of files) {
        const list = await readReturnsCsv(f);
        if (!list.length) throw new Error(`${f.name}: no returns found in it`);
        for (let i = 0; i < list.length; i += 50) {
          const r = await desk("importLabels", { source: "returns_report", labels: list.slice(i, i + 50).map(({ awb, lines, page, ret }) => ({ awb, lines, page, ret })) });
          added += r.added; already += r.already;
        }
      }
      toast.success(`${added} returns added${already ? `, ${already} updated` : ""}. You can scan them now.`);
    } catch (e) { fail(e); } finally { setBusy(false); setUploads((n) => n + 1); void index.refresh().catch(() => {}); }
  };
  const gone = (r: Row, how: "sent" | "thrown" | "") => {
    const before = r.scanned, key = returnKey(r.awb, r.orderNo ? [r.orderNo] : []);
    const m = how ? { at: Date.now(), good: 0, damaged: 0, how } : null;
    onMark(r.awb, m); index.mark(key, m && { at: m.at, how });
    desk("gone", { awb: r.awb, how, undo: !how }).catch((e) => { onMark(r.awb, before); index.mark(key, before && { at: before.at, how: before.how || "" }); fail(e); });
  };
  /** Marked from the list, for a parcel with no label left to scan. */
  const got = (r: Row, condition: "good" | "damaged") => {
    const k = index.find(r.awb)?.parcel;
    // Not known well enough here, or more than one phone fits: decide it on the scan page.
    if (!k?.look || (condition === "good" && k.look.some((l) => l.candidates.length > 0))) { onHere(r.awb); return; }
    const qty = k.lines.reduce((n, l) => n + l.qty, 0);
    index.mark(returnKey(k.awb, k.orderNos), { at: Date.now(), how: "" });
    onSave(r.skus.join(", "), {
      awb: k.awb, orderNos: k.orderNos,
      lines: k.lines.map((l, n) => {
        const x = k.look![n], clearance = condition === "good" && settings.clearanceOn && x.known && x.listed && !!x.model;
        return { sku: l.sku, qty: l.qty, modelId: x.modelId, condition, meesho: true, clearance, price: x.finish === "3D" ? settings.price3d : settings.priceMatte };
      }),
    }, condition === "good" ? { good: qty, damaged: 0 } : { good: 0, damaged: qty });
    toast.success(condition === "good" ? "Marked good" : "Marked damaged");
  };
  const small = "h-11 md:h-9";
  const action = (r: Row) => (r.state === "delivered" && !r.scanned ? (
    <div className="grid grid-cols-2 gap-2 md:w-56">
      <Button size="sm" className={small} onClick={() => got(r, "good")}>Good</Button>
      <Button size="sm" variant="destructive" className={small} onClick={() => got(r, "damaged")}>Damaged</Button>
      <Button size="sm" variant="outline" className={small} onClick={() => gone(r, "sent")}>Sent again</Button>
      <Button size="sm" variant="outline" className={small} onClick={() => gone(r, "thrown")}>Thrown away</Button>
    </div>
  ) : r.scanned?.how ? <Button size="sm" variant="ghost" className={small} onClick={() => gone(r, "")}>Undo</Button> : null);
  useEffect(() => {
    let alive = true;
    desk("expected").then((r) => { lastSeen.set("expected", r.list); if (alive) setRows(r.list); }).catch((e) => { if (alive) fail(e); });
    return () => { alive = false; };
  }, [version, uploads]);

  const rows = useMemo(() => read.map((r) => (r.awb in marks ? { ...r, scanned: marks[r.awb] } : r)), [read, marks]);
  const groups = useMemo(() => {
    const sorted = [...rows].sort((a, b) => time(b.on) - time(a.on) || a.awb.localeCompare(b.awb));
    return {
      left: sorted.filter((r) => r.state === "delivered" && !r.scanned),
      done: sorted.filter((r) => r.scanned).sort((a, b) => b.scanned!.at - a.scanned!.at),
      coming: sorted.filter((r) => r.state === "transit" && !r.scanned).reverse(),
    };
  }, [rows]);
  const box = (
    <DropZone accept=".csv" multiple busy={busy} onFiles={(f) => void upload(f)}>
      <span className="font-semibold">{rows.length ? "Upload a newer returns list (CSV)" : "Upload Meesho's returns list (CSV)"}</span>
      <span className="text-xs text-muted-foreground"><span className="hidden md:inline">Drop the file here, or click to choose it. </span>The same parcel is never added twice.</span>
    </DropZone>
  );
  if (!rows.length) {
    return (
      <Card>
        <CardHeader><CardTitle>Returns Meesho says you should have</CardTitle></CardHeader>
        <CardContent className="space-y-3"><p className="text-sm text-muted-foreground">After this, scanning a parcel's AWB shows its SKU, and any parcel that never reached you is listed here.</p>{box}</CardContent>
      </Card>
    );
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  // A search looks through all of them: a parcel may be done already, or still on its way.
  const pool = words.length ? [...groups.left, ...groups.done, ...groups.coming] : groups[show];
  const found = pool.filter((r) => {
    if (!words.length) return true;
    const l = look(r), hay = [r.awb, r.orderNo, ...r.skus, l.skinly, l.meesho, l.code, l.phone, typeOf(r)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const list = type === "all" ? found : found.filter((r) => r.type === type);
  const stateOf = (r: Row) => (r.scanned ? `${result(r)}, ${when(r.scanned.at)}` : r.state === "transit" ? `On the way${r.on ? `, due ${r.on}` : ""}` : "Not scanned yet");
  const picture = (r: Row, size: string) => {
    const l = look(r);
    return l.image ? <button type="button" className="shrink-0 cursor-zoom-in rounded-lg" aria-label={`See ${l.skinly || r.sku} large`} onClick={() => setZoom(r)}><Photo src={l.image} className={size} /></button> : <Photo className={size} />;
  };
  const about = (r: Row) => {
    const l = look(r);
    return (
      <>
        {l.phone && <p className="font-bold">{l.phone}</p>}
        <p className="flex flex-wrap gap-1.5">
          {l.meesho && <span className="rounded-md bg-pink-100 px-2 py-0.5 text-xs font-semibold text-pink-900">{l.meesho}</span>}
          {l.skinly && <span className="rounded-md bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-900">{l.skinly}</span>}
        </p>
        {r.skus.map((x, i) => <p key={i} className="break-all font-mono text-xs text-muted-foreground">{x}</p>)}
      </>
    );
  };
  return (
    <Card>
      <CardHeader><CardTitle>Returns Meesho says you should have</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search AWB, order number, SKU, design or phone" aria-label="Search returns" autoCorrect="off" spellCheck={false} className="h-12 pl-10" />
        </div>
        <div className={`grid grid-cols-3 gap-2 ${words.length ? "opacity-50" : ""}`}>
          {([["left", "not scanned yet"], ["done", "done"], ["coming", "on the way"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => { setShow(k); setQ(""); }}
              className={`rounded-xl border-2 p-3 text-center ${k === "left" && groups.left.length ? "bg-red-50 text-red-800" : k === "done" ? "bg-green-50 text-green-900" : ""} ${show === k ? "border-ink" : "border-border"}`}>
              <span className="block text-3xl font-bold tabular-nums">{groups[k].length}</span><span className="text-xs font-medium sm:text-sm">{label}</span>
            </button>
          ))}
        </div>
        {!words.length && show === "left" && groups.left.length > 0 && <p className="text-sm text-muted-foreground">Meesho has marked these delivered to you. No label left to scan? Find its photo and mark it here: Good goes back on sale, the other three add no stock. Any still here at the end is missing: raise it on Meesho.</p>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Kind of return">
          {([["all", "All"], ["customer", "Customer return"], ["rto", "RTO"]] as const).map(([k, label]) => (
            <Button key={k} type="button" size="sm" variant={type === k ? "default" : "outline"} aria-pressed={type === k} className="h-11 md:h-9" onClick={() => setType(k)}>
              {label} {k === "all" ? found.length : found.filter((r) => r.type === k).length}
            </Button>
          ))}
        </div>
        {!list.length && <p className="py-4 text-center text-sm text-muted-foreground">{words.length ? "Nothing matches." : show === "left" ? type === "all" ? "Every delivered return has been scanned." : "None of this kind." : "Nothing here."}</p>}

        <div className="divide-y md:hidden">
          {list.map((r) => (
            <div key={r.awb} className="space-y-1 py-4 text-sm">
              <div className="flex gap-3">{picture(r, "size-28")}<div className="min-w-0 space-y-1">{about(r)}<p className="break-all font-mono text-xs font-bold">{r.awb}</p></div></div>
              <p><b className={r.type === "customer" ? "text-red-700" : ""}>{typeOf(r)}</b>{r.reason ? `: ${r.reason}` : ""}</p>
              <p className="text-muted-foreground">{r.state === "delivered" && r.on ? `Delivered ${r.on} · ` : ""}<span className={r.scanned ? `font-semibold ${r.scanned.damaged ? "text-red-700" : "text-green-800"}` : ""}>{stateOf(r)}</span></p>
              {action(r) && <div className="mt-2">{action(r)}</div>}
            </div>
          ))}
        </div>
        {list.length > 0 && (
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>Photo</th><th>Product</th><th>Parcel</th><th /></tr></thead>
              <tbody className="divide-y">
                {list.map((r) => (
                  <tr key={r.awb} className="align-top [&>td]:px-2 [&>td]:py-2.5">
                    <td>{picture(r, "size-24")}</td>
                    <td className="min-w-48 space-y-1">{about(r)}</td>
                    <td className="min-w-44 space-y-0.5 text-xs">
                      <p className="font-mono text-sm font-bold">{r.awb}</p>
                      <p className="font-mono text-muted-foreground">{r.orderNo}</p>
                      <p className="text-sm"><b className={r.type === "customer" ? "text-red-700" : ""}>{typeOf(r)}</b>{r.reason ? `: ${r.reason}` : ""}</p>
                      {r.state === "delivered" && r.on && <p className="text-muted-foreground">Delivered {r.on}</p>}
                      <p className={r.scanned ? `font-semibold ${r.scanned.damaged ? "text-red-700" : "text-green-800"}` : "text-muted-foreground"}>{stateOf(r)}</p>
                    </td>
                    <td className="w-60">{action(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {box}
        <Dialog open={!!zoom} onOpenChange={(o) => { if (!o) setZoom(null); }}>
          <DialogContent className="max-h-[94vh] max-w-xl overflow-y-auto">
            {zoom && <>
              <DialogHeader><DialogTitle>{look(zoom).phone || zoom.sku}</DialogTitle><DialogDescription>{[look(zoom).code, look(zoom).skinly, look(zoom).meesho].filter(Boolean).join(" · ")}</DialogDescription></DialogHeader>
              <img src={sizedImage(look(zoom).image, 960)} alt={look(zoom).skinly || zoom.sku} className="h-[64vh] w-full rounded-xl bg-muted object-contain" />
            </>}
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
