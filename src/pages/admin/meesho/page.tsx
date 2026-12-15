import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CameraIcon, CheckCircle2Icon, ChevronLeftIcon, ChevronRightIcon, DownloadIcon, ImageOffIcon, LoaderIcon, ScanLineIcon, TrashIcon, UploadIcon } from "lucide-react";
import { Authenticated, AuthLoading, Unauthenticated } from "@/lib/firebase-hooks";
import { AdminLayout } from "@/components/admin-layout.tsx";
import { SignInButton } from "@/components/ui/signin.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label as FieldLabel } from "@/components/ui/label.tsx";
import { Checkbox } from "@/components/ui/checkbox.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { sizedImage } from "@/lib/image-cdn";
import { compareStock, planSheet, readLabelPdf, readReturnsCsv, type Label, type Plan, type Sheet } from "./files.ts";
import { finishedOnSale, planAll, tidyCode, useStockFile, type StockFile } from "./use-stock-file.ts";
import { useDesignStock, type Shelf } from "./use-design-stock.ts";
import { arm, beep } from "./beep.ts";
import { loadCatalogue } from "@/lib/catalogue.ts";
import { searchRows } from "@/lib/search-match";
import { Scanner } from "./Scanner.tsx";

/**
 * Admin › Meesho (functions/src/meesho.ts): the day's labels in, returned
 * parcels scanned, sellable pieces on Meesho's stock sheet and on Clearance.
 */
async function desk(action: string, data: Record<string, unknown> = {}) {
  const [{ functions }, { httpsCallable }] = await Promise.all([import("@/lib/firebase"), import("firebase/functions")]);
  return (await httpsCallable(functions, "meeshoDesk", { timeout: 120_000 })({ action, ...data })).data as any;
}
const fail = (e: any) => toast.error(e?.message || "Something went wrong");

type Piece = {
  id: string; sku: string; design: string; name: string; brand: string; model: string; image: string; awb: string; orderNo: string;
  scannedAt: number; status: string; meesho: boolean; onMeesho: boolean; want: boolean; delta: number; soldAwb: string;
  clearance: { status: string; price: number; held: boolean } | null;
};
type Settings = { clearanceOn: boolean; drawStock: boolean; priceMatte: number; price3d: number };
type State = { pieces: Piece[]; settings: Settings };
type Line = {
  sku: string; qty: number; design: string; name: string; finish: string; brand: string; model: string; modelId?: string; image: string;
  candidates: Array<{ id: string; brand: string; model: string }>; known: boolean; listing?: { productId: string } | null;
  designEmpty?: boolean | null; clearancePrice?: number;
  condition: "good" | "damaged" | ""; clearance: boolean; meesho: boolean; price: string;
};

function Photo({ src, className = "size-16" }: { src?: string; className?: string }) {
  return src
    ? <img src={sizedImage(src, 480)} alt="" className={`${className} shrink-0 rounded-lg border bg-muted object-contain`} />
    : <span className={`${className} grid shrink-0 place-items-center rounded-lg border bg-muted`}><ImageOffIcon className="size-5 text-muted-foreground" /></span>;
}
const when = (t: number) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const canClear = (l: Line) => l.known && !!l.listing && !!l.brand && !!l.model;

// ── Scan a return ───────────────────────────────────────────────────────────

function ScanReturn({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [parcel, setParcel] = useState<{ awb: string; orderNos: string[]; returnedAt: number | null } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState("");
  const [sku, setSku] = useState("");
  const [saved, setSaved] = useState<{ skus: string[]; good: number; damaged: number; clearance: number } | null>(null);
  // Scanning with the phone: the camera opens again for the next parcel.
  const byCamera = useRef(false);
  // Input takes no ref, so the form does: a USB scanner types into whatever has the focus.
  const form = useRef<HTMLFormElement>(null);

  const toLine = useCallback((l: any): Line => {
    const base = { ...l, qty: Number(l.qty) || 1, condition: "" as const, meesho: true, price: String(l.clearancePrice || ""), clearance: false };
    return { ...base, clearance: settings.clearanceOn && canClear(base) };
  }, [settings.clearanceOn]);

  const reset = () => { setParcel(null); setLines([]); setMissing(""); setSku(""); setCode(""); if (byCamera.current) setCamera(true); else setTimeout(() => form.current?.querySelector("input")?.focus(), 50); };

  const find = async (raw: string) => {
    const c = raw.trim();
    if (!c || busy) return;
    setCamera(false); setSaved(null); setBusy(true); setParcel(null); setLines([]); setMissing(""); setCode(c);
    try {
      const r = await desk("lookup", { code: c });
      if (!r.found) { beep("bad"); setMissing(r.code); return; }
      beep(r.returned ? "bad" : "read");
      setParcel({ awb: r.code, orderNos: r.orderNos, returnedAt: r.returned?.at || null });
      setLines(r.lines.map(toLine));
    } catch (e) { beep("bad"); fail(e); } finally { setBusy(false); }
  };

  const addBySku = async () => {
    if (!sku.trim() || busy) return;
    setBusy(true);
    try {
      const l = toLine({ qty: 1, ...(await desk("describe", { sku })) });
      setParcel({ awb: missing, orderNos: [], returnedAt: null });
      setLines([l]);
      setMissing("");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const patch = (i: number, p: Partial<Line>) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...p } : l)));
  const pickModel = async (i: number, modelId: string) => {
    if (!modelId) return;
    setBusy(true);
    try {
      const d = toLine({ ...(await desk("describe", { sku: lines[i].sku, modelId })), qty: lines[i].qty });
      patch(i, { ...d, condition: lines[i].condition, meesho: lines[i].meesho });
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const save = async () => {
    if (!parcel || busy) return;
    if (lines.some((l) => !l.condition)) { toast.error("Choose Sellable or Damaged for every item"); return; }
    setBusy(true);
    try {
      const r = await desk("saveReturn", {
        awb: parcel.awb, orderNos: parcel.orderNos,
        lines: lines.map((l) => ({ sku: l.sku, qty: l.qty, modelId: l.modelId, condition: l.condition, meesho: l.meesho, clearance: l.clearance, price: Number(l.price) })),
      });
      beep("saved");
      setSaved({ skus: lines.map((l) => (l.qty > 1 ? `${l.sku} × ${l.qty}` : l.sku)), good: r.good, damaged: r.damaged, clearance: r.clearance });
      reset();
      onSaved();
    } catch (e) { beep("bad"); fail(e); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Scan a returned parcel</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {saved && (
          <div role="status" className="rounded-xl bg-[#1b7462] p-4 text-white">
            <p className="flex items-center gap-2 text-xl font-bold"><CheckCircle2Icon className="size-6 shrink-0" /> Added to returns</p>
            {saved.skus.map((x, i) => <p key={i} className="mt-1 break-all font-mono text-2xl font-bold leading-tight">{x}</p>)}
            <p className="mt-2 text-sm">{[saved.good ? `${saved.good} sellable` : "", saved.damaged ? `${saved.damaged} damaged` : "", saved.clearance ? `${saved.clearance} on Clearance` : ""].filter(Boolean).join(" · ")}</p>
          </div>
        )}
        {parcel && !parcel.returnedAt && lines.length > 0 && (
          <div role="status" className="rounded-xl border-2 border-[#1b7462] bg-[#1b7462]/10 p-4">
            <p className="text-sm font-semibold">Scanned{parcel.awb ? ` ${parcel.awb}` : ""}. Choose the condition and save.</p>
            {lines.map((l, i) => <p key={i} className="mt-1 break-all font-mono text-2xl font-bold leading-tight">{l.sku}{l.qty > 1 ? ` × ${l.qty}` : ""}</p>)}
          </div>
        )}
        {camera ? <Scanner onCode={(c) => void find(c)} onClose={() => { byCamera.current = false; setCamera(false); }} /> : (
          <form ref={form} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); arm(); byCamera.current = false; void find(code); }}>
            <Input autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan or type the AWB or order number" className="h-12 font-mono" aria-label="AWB or order number" />
            <Button type="submit" className="h-12" disabled={busy || !code.trim()}>{busy ? <LoaderIcon className="size-4 animate-spin" /> : "Find"}</Button>
            <Button type="button" variant="outline" className="h-12" onClick={() => { arm(); byCamera.current = true; setSaved(null); setCamera(true); }} aria-label="Scan with the camera"><CameraIcon className="size-5" /></Button>
          </form>
        )}

        {missing && (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <p className="text-sm font-semibold">{missing} is not in the uploaded labels.</p>
            <p className="text-sm">Type the SKU printed on the label under Product Details.</p>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void addBySku(); }}>
              <Input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="GS5-M-76-Motorola-Edge-50-Fusion" className="bg-white font-mono" aria-label="SKU on the label" />
              <Button type="submit" disabled={busy || !sku.trim()}>Use SKU</Button>
            </form>
          </div>
        )}

        {parcel?.returnedAt && (
          <p className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm font-semibold text-destructive">
            This parcel was already scanned on {when(parcel.returnedAt)}. It is not counted again.
          </p>
        )}

        {parcel && !parcel.returnedAt && lines.map((l, i) => (
          <div key={i} className="space-y-3 rounded-xl border-2 p-4">
            <div className="flex gap-4">
              <Photo src={l.image} className="size-28" />
              <div className="min-w-0 space-y-1">
                <p className="text-lg font-bold leading-tight">{l.name || l.sku}</p>
                {l.model && <p className="font-semibold">{l.brand} {l.model}</p>}
                {l.finish && <p className="text-sm text-muted-foreground">{l.finish} · Qty {l.qty}</p>}
              </div>
            </div>
            {l.candidates.length > 0 && (
              <label className="block text-sm font-medium">This SKU fits more than one phone. Which one is it?
                <select className="mt-1 block h-10 w-full rounded-md border bg-background px-2" value="" onChange={(e) => void pickModel(i, e.target.value)}>
                  <option value="">Choose</option>
                  {l.candidates.map((m) => <option key={m.id} value={m.id}>{m.brand} {m.model}</option>)}
                </select>
              </label>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={l.condition === "good" ? "default" : "outline"} className="h-12" onClick={() => patch(i, { condition: "good" })}>Sellable</Button>
              <Button type="button" variant={l.condition === "damaged" ? "destructive" : "outline"} className="h-12" onClick={() => patch(i, { condition: "damaged" })}>Damaged</Button>
            </div>
            {l.condition === "good" && (
              <div className="space-y-2 text-sm">
                <label className="flex items-center gap-2"><Checkbox checked={l.meesho} onCheckedChange={(v) => patch(i, { meesho: v === true })} /> Add to the Meesho stock sheet</label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2">
                    <Checkbox checked={l.clearance} disabled={!canClear(l)} onCheckedChange={(v) => patch(i, { clearance: v === true })} /> Put on Clearance at ₹
                  </label>
                  <Input value={l.price} onChange={(e) => patch(i, { price: e.target.value.replace(/\D/g, "") })} disabled={!l.clearance} inputMode="numeric" className="h-9 w-20" aria-label="Clearance price" />
                </div>
                {!canClear(l) && <p className="text-muted-foreground">{!l.known ? "Not a phone skin of ours, so it can't go on Clearance from here." : !l.model ? "Clearance needs the phone model." : "This design has no phone skin listing on the website."}</p>}
                {l.designEmpty && l.meesho && l.clearance && (
                  <p className="rounded-lg bg-amber-50 p-2 text-amber-900">{l.design} is finished. If this piece sells in both places, one order has to be cancelled. Untick one to be safe.</p>
                )}
              </div>
            )}
          </div>
        ))}

        {parcel && (
          <div className="flex gap-2">
            {!parcel.returnedAt && <Button className="h-12 flex-1" disabled={busy || lines.some((l) => !l.condition)} onClick={() => void save()}>{busy ? "Saving…" : "Save return"}</Button>}
            <Button variant="outline" className="h-12" disabled={busy} onClick={reset}>{parcel.returnedAt ? "Scan next" : "Cancel"}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Labels ──────────────────────────────────────────────────────────────────

function Labels({ onSaved }: { onSaved: () => void }) {
  const [labels, setLabels] = useState<Label[]>([]);
  const [source, setSource] = useState<"labels" | "returns_report">("labels");
  const [old, setOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [use, setUse] = useState<Array<{ awb: string; sku: string; orderNo: string; image: string }>>([]);
  const [drawn, setDrawn] = useState<Array<{ code: string; unit: string; before: number; after: number }>>([]);
  const bad = labels.filter((l) => !l.awb || !l.lines.length);
  const good = labels.filter((l) => l.awb && l.lines.length);

  const choose = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true); setUse([]); setDrawn([]);
    try {
      const csv = files.filter((f) => /\.csv$/i.test(f.name)), pdf = files.filter((f) => /\.pdf$/i.test(f.name));
      if (csv.length && pdf.length) throw new Error("Choose label PDFs or the returns CSV, not both together");
      if (!csv.length && !pdf.length) throw new Error("Choose Meesho's label PDF, or the returns report as CSV");
      const out: Label[] = [];
      for (const f of csv.length ? csv : pdf) out.push(...(csv.length ? await readReturnsCsv(f) : await readLabelPdf(f)));
      setSource(csv.length ? "returns_report" : "labels");
      setLabels(out);
      if (!out.length) toast.error("Nothing found in that file");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true);
    let added = 0, already = 0;
    const pieces: typeof use = [];
    try {
      for (let i = 0; i < good.length; i += 50) {
        const r = await desk("importLabels", { labels: good.slice(i, i + 50).map(({ awb, lines }) => ({ awb, lines })), recordOnly: old, source });
        added += r.added; already += r.already; pieces.push(...r.use);
        setUse([...pieces]);
        if (r.stock?.taken?.length) setDrawn((d) => [...d, ...r.stock.taken]);
        if (r.stockError) toast.error(r.stockError);
      }
      toast.success(`${added} saved${already ? `, ${already} were already here` : ""}`);
      setLabels([]);
    } catch (e) { fail(e); } finally { setBusy(false); onSaved(); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Upload labels</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">Upload the label PDFs you download from Meesho each day. Only the AWB, SKU, quantity and order number are saved. The returns report (CSV) also works, for returns that carry a new AWB.</p>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed p-8 text-center hover:bg-muted/50">
          {busy ? <LoaderIcon className="size-6 animate-spin" /> : <UploadIcon className="size-6" />}
          <span className="font-semibold">Choose label PDFs or the returns CSV</span>
          <input type="file" multiple accept=".pdf,.csv" className="sr-only" disabled={busy} onChange={(e) => { const f = [...(e.target.files || [])]; e.target.value = ""; void choose(f); }} />
        </label>

        {use.length > 0 && (
          <div className="space-y-3 rounded-xl border-2 border-brand bg-brand/5 p-4">
            <p className="font-bold">Send the ready piece for {use.length === 1 ? "this order" : `these ${use.length} orders`}. Don't cut a new one.</p>
            {use.map((u, i) => (
              <div key={i} className="flex items-center gap-3 text-sm">
                <Photo src={u.image} />
                <div className="min-w-0"><p className="break-all font-mono font-semibold">{u.sku}</p><p className="text-muted-foreground">AWB {u.awb}</p></div>
              </div>
            ))}
          </div>
        )}

        {drawn.length > 0 && (
          <div className="rounded-xl border-2 p-4 text-sm">
            <p className="mb-2 font-bold">Taken off the website's stock</p>
            {drawn.map((d, i) => (
              <p key={i} className={d.after <= 0 ? "font-semibold text-destructive" : ""}>
                <span className="font-mono">{d.code}</span>: {d.before} → {d.after} {d.unit === "sheets" ? "sheets" : "m"}{d.after <= 0 ? " (finished: the next Meesho sheet sets it to 0)" : ""}
              </p>
            ))}
          </div>
        )}

        {labels.length > 0 && (
          <div className="space-y-3">
            <p className="text-sm font-semibold">{good.length} read{bad.length ? `, ${bad.length} could not be read` : ""}</p>
            {bad.map((l, i) => <p key={i} className="text-sm text-destructive">{l.page}: no {!l.awb ? "AWB" : "SKU"} found</p>)}
            <div className="max-h-72 divide-y overflow-y-auto rounded-lg border">
              {good.map((l, i) => (
                <div key={i} className="px-3 py-2 text-sm">
                  <span className="font-mono font-semibold">{l.awb}</span>
                  {l.lines.map((x, n) => <span key={n} className="block break-all font-mono text-xs text-muted-foreground">{x.sku}{x.qty > 1 ? ` × ${x.qty}` : ""}</span>)}
                </div>
              ))}
            </div>
            {source === "labels" && (
              <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={old} onCheckedChange={(v) => setOld(v === true)} /> These are old orders, already shipped. Only remember their AWBs: no ready pieces and no stock are used for them.</label>
            )}
            <div className="flex gap-2">
              <Button disabled={busy || !good.length} onClick={() => void save()}>{busy ? "Saving…" : `Save ${good.length}`}</Button>
              <Button variant="outline" disabled={busy} onClick={() => setLabels([])}>Cancel</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Pieces ──────────────────────────────────────────────────────────────────

const STATUS: Record<string, string> = { ready: "Ready", sold_meesho: "Sold on Meesho", sold_clearance: "Sold on Clearance", damaged: "Damaged", removed: "Removed" };

function Pieces({ pieces, onChanged }: { pieces: Piece[]; onChanged: () => void }) {
  const [show, setShow] = useState("ready");
  const rows = pieces.filter((p) => p.status === show);
  const remove = async (p: Piece) => {
    if (!window.confirm(`Remove ${p.sku}? It also comes off Clearance, and the next Meesho sheet takes it out.`)) return;
    try { await desk("removePiece", { id: p.id }); toast.success("Removed"); onChanged(); } catch (e) { fail(e); }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Returned pieces</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {Object.entries(STATUS).map(([k, label]) => (
            <Button key={k} size="sm" variant={show === k ? "default" : "outline"} onClick={() => setShow(k)}>{label} {pieces.filter((p) => p.status === k).length}</Button>
          ))}
        </div>
        {!rows.length && <p className="py-6 text-center text-sm text-muted-foreground">Nothing here yet.</p>}
        <div className="divide-y">
          {rows.map((p) => (
            <div key={p.id} className="flex items-center gap-3 py-3">
              <Photo src={p.image} />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-semibold">{p.name || p.sku}{p.model ? ` · ${p.brand} ${p.model}` : ""}</p>
                <p className="break-all font-mono text-xs text-muted-foreground">{p.sku}</p>
                <p className="text-xs text-muted-foreground">
                  Back {when(p.scannedAt)}
                  {p.status === "ready" && p.meesho ? (p.onMeesho ? " · on Meesho" : " · goes in the next Meesho sheet") : ""}
                  {p.status === "ready" && p.clearance && p.clearance.status !== "removed" ? ` · Clearance ₹${p.clearance.price}${p.clearance.held ? " (someone is paying)" : ""}` : ""}
                  {p.status !== "ready" && p.onMeesho ? " · take it off with the next Meesho sheet" : ""}
                </p>
              </div>
              {p.status === "ready" && <Button size="icon" variant="ghost" onClick={() => void remove(p)} aria-label={`Remove ${p.sku}`}><TrashIcon className="size-4" /></Button>}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Stock sheet ─────────────────────────────────────────────────────────────

/** Shared by Returns and Stock sheet: what the sheet will change, and the two steps after it. */
function PlanList({ plan }: { plan: Plan }) {
  return (
    <>
      <ul className="space-y-1 text-sm">
        <li><b>{plan.added}</b> returned {plan.added === 1 ? "piece" : "pieces"} added</li>
        <li><b>{plan.removed}</b> sold or removed {plan.removed === 1 ? "piece" : "pieces"} taken off</li>
        <li><b>{plan.zeroed.toLocaleString("en-IN")}</b> listings of finished designs lowered</li>
        {plan.refilled > 0 && <li><b>{plan.refilled.toLocaleString("en-IN")}</b> sold-out {plan.refilled === 1 ? "phone" : "phones"} back to 1, because the website still has the design</li>}
        {plan.restocked > 0 && <li><b>{plan.restocked.toLocaleString("en-IN")}</b> listings of restocked designs set</li>}
      </ul>
      {plan.notFound.length > 0 && (
        <div className="text-sm text-amber-800"><p className="font-medium">Not in the inventory file, so not changed. Choose a new file if these are new listings:</p>{plan.notFound.map((p) => <p key={p.id} className="break-all font-mono text-xs">{p.sku}</p>)}</div>
      )}
    </>
  );
}

function UploadedBox({ file, onChanged }: { file: StockFile; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!file.pending) return null;
  const done = async () => {
    setBusy(true);
    try { await file.uploaded(); toast.success("Marked as uploaded"); onChanged(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded-xl border-2 border-brand bg-brand/5 p-4">
      <p className="font-bold">Upload the sheet from {when(file.pending.at)} on Meesho</p>
      <p className="text-sm">Then press the button. It is how this page knows Meesho's new stock.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void done()}>I uploaded it on Meesho</Button>
        <Button variant="outline" disabled={busy} onClick={() => void file.discard().catch(fail)}>I won't use that sheet</Button>
      </div>
    </div>
  );
}

function FilePicker({ file, busy, onPick }: { file: StockFile; busy: boolean; onPick: (f: File) => void }) {
  const s = file.saved;
  return (
    <label className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed p-4 text-center hover:bg-muted/50">
      {busy ? <LoaderIcon className="size-5 animate-spin" /> : <UploadIcon className="size-5" />}
      <span className="text-sm font-semibold">{s ? "Change the inventory file" : "Choose Meesho's inventory file (.xlsx), only this once"}</span>
      {s && <span className="text-xs text-muted-foreground">Using {s.name} from {when(s.at)}. Change it when you add listings, or change stock on Meesho yourself.</span>}
      <input type="file" accept=".xlsx" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick(f); }} />
    </label>
  );
}

// ── Returns, day by day ─────────────────────────────────────────────────────

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const isoDay = (d: Date) => d.toLocaleDateString("en-CA");

function Returns({ pieces, file, shelf, onChanged }: { pieces: Piece[]; file: StockFile; shelf: Shelf; onChanged: () => void }) {
  const [day, setDay] = useState(() => dayStart(new Date()));
  const [rows, setRows] = useState<Piece[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [zeroed, setZeroed] = useState<string[]>([]);
  const move = (n: number) => setDay((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  const today = isoDay(day) === isoDay(new Date());

  // `pieces` changes after every save, so the day is read again with it.
  useEffect(() => {
    let alive = true;
    setRows(null);
    desk("returns", { from: day.getTime(), to: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() })
      .then((r) => { if (alive) setRows(r.pieces); })
      .catch((e) => { if (alive) { setRows([]); fail(e); } });
    return () => { alive = false; };
  }, [day, pieces]);

  const make = async (f?: File) => {
    if (!shelf.list) { toast.error(shelf.error || "The website's stock is still loading. Try again in a moment."); return; }
    setBusy(true);
    try {
      const { sheet, empty } = await file.open(f);
      const p = planAll(sheet, empty, pieces, compareStock(sheet, (d) => !!shelf.byKey.get(d)?.has).refill);
      setPlan(p); setZeroed(finishedOnSale(sheet, empty));
      if (!p.changes.size && !p.settled.length) { toast.info("Meesho's stock is already right. Nothing to upload."); return; }
      await file.download(sheet, p);
      toast.success("Sheet downloaded. Upload it on Meesho.");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const good = rows?.filter((p) => p.status !== "damaged").length || 0;
  const waiting = pieces.filter((p) => p.delta !== 0).length;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>Meesho stock update</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{waiting ? `${waiting} ${waiting === 1 ? "change is" : "changes are"} waiting, from every day so far.` : "No returned pieces are waiting."} In the same sheet, designs finished on the website go to 0, and phones that sold out go back to 1 while the website has the design.</p>
          {file.pending ? <UploadedBox file={file} onChanged={() => { setPlan(null); onChanged(); }} />
            : file.saved ? <Button className="h-12 w-full sm:w-auto" disabled={busy} onClick={() => void make()}>{busy ? <LoaderIcon className="mr-2 size-4 animate-spin" /> : <DownloadIcon className="mr-2 size-4" />} Download Meesho stock sheet</Button>
              : file.saved === null ? <FilePicker file={file} busy={busy} onPick={(f) => void make(f)} /> : null}
          {plan && <PlanList plan={plan} />}
          {plan && zeroed.length > 0 && <p className="text-sm">Finished on the website, so set to 0: <span className="font-mono">{zeroed.join(", ")}</span></p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Returns on {day.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}</CardTitle>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="outline" aria-label="Day before" onClick={() => move(-1)}><ChevronLeftIcon className="size-4" /></Button>
              <Input type="date" aria-label="Day" className="w-40" max={isoDay(new Date())} value={isoDay(day)} onChange={(e) => { if (e.target.value) setDay(dayStart(new Date(`${e.target.value}T00:00`))); }} />
              <Button size="icon" variant="outline" aria-label="Next day" disabled={today} onClick={() => move(1)}><ChevronRightIcon className="size-4" /></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!rows ? <Skeleton className="h-32 w-full" /> : !rows.length ? <p className="py-6 text-center text-sm text-muted-foreground">No returns were scanned on this day.</p> : (
            <>
              <p className="mb-3 text-sm font-semibold">{rows.length} {rows.length === 1 ? "piece" : "pieces"}: {good} sellable, {rows.length - good} damaged</p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>Time</th><th>Photo</th><th>Item</th><th>AWB and order</th><th>Condition</th><th>Meesho</th><th>Clearance</th></tr></thead>
                  <tbody className="divide-y">
                    {rows.map((p) => (
                      <tr key={p.id} className="align-top [&>td]:px-2 [&>td]:py-3">
                        <td className="whitespace-nowrap tabular-nums">{new Date(p.scannedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</td>
                        <td><Photo src={p.image} className="size-14" /></td>
                        <td className="min-w-48"><span className="font-semibold">{p.name || p.sku}</span>{p.model && <span className="block">{p.brand} {p.model}</span>}<span className="block break-all font-mono text-xs text-muted-foreground">{p.sku}</span></td>
                        <td className="font-mono text-xs">{p.awb || "—"}{p.orderNo && <span className="block text-muted-foreground">{p.orderNo}</span>}</td>
                        <td className="whitespace-nowrap">{p.status === "ready" ? "Sellable" : STATUS[p.status] || p.status}</td>
                        <td className="whitespace-nowrap">{p.status !== "ready" ? (p.onMeesho ? "Comes off in next sheet" : "—") : !p.meesho ? "Not listed" : p.onMeesho ? "Stock updated" : "In next sheet"}</td>
                        <td className="whitespace-nowrap">{!p.clearance || p.clearance.status === "removed" ? "—" : p.clearance.status === "sold" ? "Sold" : `₹${p.clearance.price}`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ── Stock sheet, with designs typed in ──────────────────────────────────────

const parseCodes = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(tidyCode);

function StockSheet({ pieces, file, shelf, onChanged }: { pieces: Piece[]; file: StockFile; shelf: Shelf; onChanged: () => void }) {
  const [data, setData] = useState<{ sheet: Sheet; empty: string[] } | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [zeroText, setZeroText] = useState("");
  const [setText, setSetText] = useState("");
  const [busy, setBusy] = useState(false);

  const typed = useMemo(() => parseCodes(zeroText), [zeroText]);
  const sets = useMemo(() => setText.split(/[\s,]+/).filter(Boolean).map((x) => {
    const [c, q] = x.split("="); const code = tidyCode(c || "");
    return code && /^\d{1,4}$/.test(q || "") ? { code, qty: Number(q) } : null;
  }), [setText]);
  const wrong = typed.includes(null) || sets.includes(null);
  const typedCodes = useMemo(() => typed.filter((c): c is string => !!c), [typed]);
  const setCodes = useMemo(() => sets.filter((s): s is { code: string; qty: number } => !!s), [sets]);

  const offers = useMemo(() => (data ? finishedOnSale(data.sheet, data.empty) : []), [data]);
  const plan = useMemo(() => {
    if (!data || !shelf.list) return null;
    const zero = [...offers.filter((c) => !skip.has(c)), ...typedCodes].filter((c) => !setCodes.some((s) => s.code === c));
    return planSheet(data.sheet, pieces, zero, setCodes, compareStock(data.sheet, (d) => !!shelf.byKey.get(d)?.has).refill);
  }, [data, shelf, pieces, offers, skip, typedCodes, setCodes]);

  const open = useCallback(async (f?: File) => {
    setBusy(true);
    try { setData(await file.open(f)); setSkip(new Set()); } catch (e) { fail(e); } finally { setBusy(false); }
  }, [file.open]);
  // The saved file opens by itself; again after an upload is marked, which changes it.
  useEffect(() => { if (file.saved) void open(); }, [file.saved, open]);

  const download = async () => {
    if (!data || !plan) return;
    setBusy(true);
    try { await file.download(data.sheet, plan); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const zeroSite = async () => {
    if (!window.confirm(`Set the website's stock of ${typedCodes.join(", ")} to 0 as well? Every product made from ${typedCodes.length === 1 ? "it" : "them"} will show sold out.`)) return;
    setBusy(true);
    try {
      const r = await desk("zeroWebsite", { codes: typedCodes });
      if (r.done.length) toast.success(`Website stock is 0 for ${r.done.join(", ")}`);
      if (r.missing.length) toast.error(`Not in the website's stock: ${r.missing.join(", ")}`);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Finished and restocked designs</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <FilePicker file={file} busy={busy} onPick={(f) => void open(f)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <FieldLabel htmlFor="mz">Finished designs: set to 0</FieldLabel>
            <Input id="mz" value={zeroText} onChange={(e) => setZeroText(e.target.value)} placeholder="M-147, L-185" className="font-mono" />
            {typedCodes.length > 0 && <Button size="sm" variant="outline" className="mt-1" disabled={busy || wrong} onClick={() => void zeroSite()}>Set them to 0 on the website too</Button>}
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor="ms">Restocked designs: set stock on Meesho</FieldLabel>
            <Input id="ms" value={setText} onChange={(e) => setSetText(e.target.value)} placeholder="R-17=10, M-135=5" className="font-mono" />
            <p className="text-xs text-muted-foreground">Applies to every phone of that design. This is Meesho only: add the website's sheets in Products, under Rolls Management or Cutouts.</p>
          </div>
        </div>
        {wrong && <p className="text-sm text-destructive">Write codes like M-147, and restocks like R-17=10.</p>}

        {offers.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Finished on the website but still on sale on Meesho. Ticked ones go to 0.</p>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {offers.map((c) => (
                <label key={c} className="flex items-center gap-1.5 font-mono text-sm">
                  <Checkbox checked={!skip.has(c)} onCheckedChange={(v) => setSkip((s) => { const n = new Set(s); if (v === true) n.delete(c); else n.add(c); return n; })} /> {c}
                </label>
              ))}
            </div>
          </div>
        )}

        {plan && !file.pending && (
          <div className="space-y-3 rounded-xl border-2 p-4">
            <PlanList plan={plan} />
            <Button className="h-11" disabled={busy || wrong || (!plan.changes.size && !plan.settled.length)} onClick={() => void download()}><DownloadIcon className="mr-2 size-4" /> Download sheet</Button>
          </div>
        )}
        <UploadedBox file={file} onChanged={() => { setZeroText(""); setSetText(""); onChanged(); }} />
      </CardContent>
    </Card>
  );
}

// ── The shelf: Skinly's own stock beside Meesho's ────────────────────────────

const LOW: Record<"sheets" | "m", number> = { sheets: 2, m: 1 };

export function ShelfStock({ shelf, file, pieces }: { shelf: Shelf; file: StockFile; pieces: Piece[] }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [photos, setPhotos] = useState<Map<string, string>>(new Map());
  const [q, setQ] = useState("");
  const [show, setShow] = useState<"all" | "low" | "out" | "check">("all");
  const [onlyMeesho, setOnlyMeesho] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (file.saved) void file.open().then((o) => setSheet(o.sheet)).catch(fail);
  }, [file.saved, file.open]);
  useEffect(() => {
    void loadCatalogue().then((c) => {
      const m = new Map<string, string>();
      for (const p of c?.products || []) {
        const k = tidyCode(p.design || ""), url = p.images?.[0]?.url;
        if (k && url && (!m.has(k) || p.gadgetCategory === "phone")) m.set(k, url);
      }
      setPhotos(m);
    });
  }, []);

  const meesho = useMemo(() => (sheet && shelf.list ? compareStock(sheet, (d) => !!shelf.byKey.get(d)?.has) : null), [sheet, shelf]);
  const ready = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pieces) if (p.status === "ready" && p.design) { const k = tidyCode(p.design) || p.design; m.set(k, (m.get(k) || 0) + 1); }
    return m;
  }, [pieces]);
  if (shelf.error) return <p className="text-sm text-destructive">{shelf.error}</p>;
  if (!shelf.list) return <Skeleton className="h-64 w-full" />;

  const check = new Set(meesho?.offMeesho || []);
  const base = meesho && onlyMeesho ? shelf.list.filter((d) => meesho.count.has(d.key)) : shelf.list;
  const groups = {
    all: base, low: base.filter((d) => d.has && d.left <= LOW[d.unit]), out: base.filter((d) => !d.has), check: base.filter((d) => check.has(d.key)),
  };
  const rows = q.trim() ? searchRows(groups[show], q, (d) => `${d.code} ${d.key}`, (d) => `${d.code} ${d.key} ${d.name} ${d.finish}`) : groups[show];

  const zero = async (codes: string[]) => {
    if (!window.confirm(`Set the website's stock to 0 for ${codes.join(", ")}? Every product made from ${codes.length === 1 ? "it" : "them"} will show sold out on goskinly.com.`)) return;
    setBusy(true);
    try { const r = await desk("zeroWebsite", { codes }); toast.success(`Website stock is 0 for ${r.done.length} ${r.done.length === 1 ? "design" : "designs"}`); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Skinly stock, live</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">One sheet makes one skin for any phone. It comes off here when goskinly.com sells it or a Meesho label is uploaded.{!meesho && " Choose Meesho's inventory file in Returns once to see Meesho's side here."}</p>
        {check.size > 0 && (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <p className="font-semibold">{check.size} {check.size === 1 ? "design is" : "designs are"} at 0 on Meesho, but the website still sells {check.size === 1 ? "it" : "them"}.</p>
            <p>If the sheets are really finished, set the website to 0. If you do have them, put them back on Meesho in Stock sheet, like M-147=1.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="bg-white" onClick={() => setShow("check")}>See {check.size === 1 ? "it" : "them"}</Button>
              <Button size="sm" disabled={busy} onClick={() => void zero([...check].map((k) => shelf.byKey.get(k)!.code).slice(0, 60))}>All finished: set the website to 0</Button>
            </div>
          </div>
        )}
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a code or design, e.g. M-76" aria-label="Search designs" />
        <div className="flex flex-wrap items-center gap-2">
          {([["all", "All"], ["low", "Low"], ["out", "Finished"], ["check", "Doesn't match"]] as const).map(([k, label]) => (
            <Button key={k} size="sm" variant={show === k ? "default" : "outline"} onClick={() => setShow(k)}>{label} {groups[k].length}</Button>
          ))}
          {meesho && <label className="ml-auto flex items-center gap-2 text-sm"><Checkbox checked={onlyMeesho} onCheckedChange={(v) => setOnlyMeesho(v === true)} /> Only designs on Meesho</label>}
        </div>
        {!rows.length && <p className="py-6 text-center text-sm text-muted-foreground">No designs here.</p>}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>Design</th><th className="!text-right">Skinly stock</th><th>Meesho phones on sale</th><th>Ready pieces</th><th /></tr></thead>
              <tbody className="divide-y">
                {rows.map((d) => {
                  const m = meesho?.count.get(d.key);
                  return (
                    <tr key={`${d.unit}-${d.code}`} className="[&>td]:px-2 [&>td]:py-2">
                      <td><div className="flex min-w-48 items-center gap-3"><Photo src={photos.get(d.key) || d.image} className="size-12" /><div><span className="font-mono font-bold">{d.code}</span><span className="block text-xs text-muted-foreground">{d.name}</span></div></div></td>
                      <td className={`whitespace-nowrap text-right text-lg font-bold tabular-nums ${!d.has ? "text-destructive" : d.left <= LOW[d.unit] ? "text-amber-700" : ""}`}>{d.left} <span className="text-xs font-normal">{d.unit === "m" ? "m" : d.left === 1 ? "sheet" : "sheets"}</span></td>
                      <td className="whitespace-nowrap tabular-nums">{m ? `${m.live} of ${m.listings}` : "—"}</td>
                      <td className="tabular-nums">{ready.get(d.key) || "—"}</td>
                      <td className="text-right">{check.has(d.key) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void zero([d.code])}>Set website to 0</Button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsCard({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [on, setOn] = useState(settings.clearanceOn);
  const [draw, setDraw] = useState(settings.drawStock);
  const [matte, setMatte] = useState(String(settings.priceMatte));
  const [three, setThree] = useState(String(settings.price3d));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await desk("saveSettings", { clearanceOn: on, drawStock: draw, priceMatte: Number(matte), price3d: Number(three) }); toast.success("Saved"); onSaved(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Settings</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={on} onCheckedChange={(v) => setOn(v === true)} /> Put sellable returns on Clearance too</label>
        <label className="flex items-start gap-2 text-sm font-medium"><Checkbox className="mt-0.5" checked={draw} onCheckedChange={(v) => setDraw(v === true)} /> Take the sheet or roll off the website's stock when a Meesho label is uploaded. Turn this off if you lower it yourself.</label>
        <div className="flex gap-4">
          <div className="space-y-1"><FieldLabel htmlFor="pm">Matte price ₹</FieldLabel><Input id="pm" inputMode="numeric" className="w-28" value={matte} onChange={(e) => setMatte(e.target.value.replace(/\D/g, ""))} /></div>
          <div className="space-y-1"><FieldLabel htmlFor="p3">3D price ₹</FieldLabel><Input id="p3" inputMode="numeric" className="w-28" value={three} onChange={(e) => setThree(e.target.value.replace(/\D/g, ""))} /></div>
        </div>
        <p className="text-sm text-muted-foreground">These are filled in when you scan a return. You can change both for a single piece.</p>
        <Button disabled={busy || !Number(matte) || !Number(three)} onClick={() => void save()}>Save</Button>
      </CardContent>
    </Card>
  );
}

export function MeeshoDesk() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => { setError(""); desk("state").then(setState).catch((e) => setError(e?.message || "Could not load")); }, []);
  useEffect(load, [load]);
  const file = useStockFile(desk);
  const shelf = useDesignStock();

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold md:text-3xl"><ScanLineIcon className="size-7" /> Meesho</h1>
        <p className="mt-1 text-sm text-muted-foreground">Scan what came back, sell it again on Meesho and Clearance, and keep Meesho's stock right.</p>
      </div>
      {error && <div className="flex items-center gap-3 text-sm text-destructive">{error}<Button size="sm" variant="outline" onClick={load}>Try again</Button></div>}
      {!state && !error && <Skeleton className="h-64 w-full" />}
      {state && (
        <Tabs defaultValue="scan">
          <TabsList className="h-auto w-full flex-wrap justify-start">
            <TabsTrigger value="scan">Scan return</TabsTrigger>
            <TabsTrigger value="returns">Returns</TabsTrigger>
            <TabsTrigger value="labels">Labels</TabsTrigger>
            <TabsTrigger value="pieces">Pieces ({state.pieces.filter((p) => p.status === "ready").length})</TabsTrigger>
            <TabsTrigger value="shelf">Skinly stock</TabsTrigger>
            <TabsTrigger value="sheet">Stock sheet</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          <TabsContent value="scan"><ScanReturn settings={state.settings} onSaved={load} /></TabsContent>
          <TabsContent value="returns"><Returns pieces={state.pieces} file={file} shelf={shelf} onChanged={load} /></TabsContent>
          <TabsContent value="labels"><Labels onSaved={load} /></TabsContent>
          <TabsContent value="pieces"><Pieces pieces={state.pieces} onChanged={load} /></TabsContent>
          <TabsContent value="shelf"><ShelfStock shelf={shelf} file={file} pieces={state.pieces} /></TabsContent>
          <TabsContent value="sheet"><StockSheet pieces={state.pieces} file={file} shelf={shelf} onChanged={load} /></TabsContent>
          <TabsContent value="settings"><SettingsCard settings={state.settings} onSaved={load} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
}

export default function MeeshoPage() {
  return (
    <AdminLayout>
      <AuthLoading><Skeleton className="h-64 w-full" /></AuthLoading>
      <Unauthenticated><div className="py-20 text-center"><SignInButton /></div></Unauthenticated>
      <Authenticated><MeeshoDesk /></Authenticated>
    </AdminLayout>
  );
}
