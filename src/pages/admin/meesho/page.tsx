import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CameraIcon, DownloadIcon, ImageOffIcon, LoaderIcon, ScanLineIcon, TrashIcon, UploadIcon } from "lucide-react";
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
import { planSheet, readLabelPdf, readReturnsCsv, readStockSheet, writeStockSheet, type Label, type Sheet } from "./files.ts";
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
type Settings = { clearanceOn: boolean; priceMatte: number; price3d: number };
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
  // Input takes no ref, so the form does: a USB scanner types into whatever has the focus.
  const form = useRef<HTMLFormElement>(null);

  const toLine = useCallback((l: any): Line => {
    const base = { ...l, qty: Number(l.qty) || 1, condition: "" as const, meesho: true, price: String(l.clearancePrice || ""), clearance: false };
    return { ...base, clearance: settings.clearanceOn && canClear(base) };
  }, [settings.clearanceOn]);

  const reset = () => { setParcel(null); setLines([]); setMissing(""); setSku(""); setCode(""); setTimeout(() => form.current?.querySelector("input")?.focus(), 50); };

  const find = async (raw: string) => {
    const c = raw.trim();
    if (!c || busy) return;
    setCamera(false); setBusy(true); setParcel(null); setLines([]); setMissing(""); setCode(c);
    try {
      const r = await desk("lookup", { code: c });
      if (!r.found) { setMissing(r.code); return; }
      setParcel({ awb: r.code, orderNos: r.orderNos, returnedAt: r.returned?.at || null });
      setLines(r.lines.map(toLine));
    } catch (e) { fail(e); } finally { setBusy(false); }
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
      toast.success(r.good ? `${r.good} sellable saved${r.clearance ? `, ${r.clearance} on Clearance` : ""}` : `${r.damaged} damaged saved`);
      reset();
      onSaved();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Scan a returned parcel</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {camera ? <Scanner onCode={(c) => void find(c)} onClose={() => setCamera(false)} /> : (
          <form ref={form} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void find(code); }}>
            <Input autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="Scan or type the AWB or order number" className="h-12 font-mono" aria-label="AWB or order number" />
            <Button type="submit" className="h-12" disabled={busy || !code.trim()}>{busy ? <LoaderIcon className="size-4 animate-spin" /> : "Find"}</Button>
            <Button type="button" variant="outline" className="h-12" onClick={() => setCamera(true)} aria-label="Scan with the camera"><CameraIcon className="size-5" /></Button>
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
                <p className="break-all font-mono text-xs text-muted-foreground">{l.sku}</p>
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
  const bad = labels.filter((l) => !l.awb || !l.lines.length);
  const good = labels.filter((l) => l.awb && l.lines.length);

  const choose = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true); setUse([]);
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
              <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={old} onCheckedChange={(v) => setOld(v === true)} /> These are old orders, already shipped. Only remember their AWBs and don't use ready pieces for them.</label>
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

/** Downloaded but not yet marked uploaded: kept in the browser, so a reload doesn't lose the question. */
const PENDING_KEY = "skinly_meesho_sheet_pending";
type Pending = Array<{ id: string; onMeesho: boolean }>;
const readPending = (): Pending | null => { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || "null"); } catch { return null; } };

const CODE = /^([A-Z]{1,2})-?0*(\d{1,4})$/;
const parseCodes = (s: string) => s.toUpperCase().split(/[\s,]+/).filter(Boolean).map((x) => { const m = CODE.exec(x); return m ? `${m[1]}-${m[2]}` : null; });

function StockSheet({ pieces, onChanged }: { pieces: Piece[]; onChanged: () => void }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [empty, setEmpty] = useState<string[]>([]);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [zeroText, setZeroText] = useState("");
  const [setText, setSetText] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPendingState] = useState<Pending | null>(readPending);
  const setPending = (p: Pending | null) => {
    setPendingState(p);
    try { if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p)); else localStorage.removeItem(PENDING_KEY); } catch { /* private window */ }
  };

  const typed = useMemo(() => parseCodes(zeroText), [zeroText]);
  const sets = useMemo(() => setText.toUpperCase().split(/[\s,]+/).filter(Boolean).map((x) => {
    const [c, q] = x.split("="); const m = CODE.exec(c || "");
    return m && /^\d{1,4}$/.test(q || "") ? { code: `${m[1]}-${m[2]}`, qty: Number(q) } : null;
  }), [setText]);
  const wrong = typed.includes(null) || sets.includes(null);
  const typedCodes = typed.filter((c): c is string => !!c);
  const setCodes = sets.filter((s): s is { code: string; qty: number } => !!s);

  // Finished on the website, still for sale on Meesho.
  const offers = useMemo(() => {
    if (!sheet) return [];
    const live = new Set(sheet.rows.filter((r) => r.stock > 0).map((r) => r.design));
    return [...new Set(empty.map((c) => { const m = CODE.exec(c); return m ? `${m[1]}-${m[2]}` : c; }))].filter((c) => live.has(c));
  }, [sheet, empty]);
  const zero = useMemo(() => [...offers.filter((c) => !skip.has(c)), ...typedCodes].filter((c) => !setCodes.some((s) => s.code === c)), [offers, skip, typedCodes, setCodes]);
  const plan = useMemo(() => (sheet ? planSheet(sheet, pieces, zero, setCodes) : null), [sheet, pieces, zero, setCodes]);

  const open = async (f?: File) => {
    if (!f) return;
    setBusy(true);
    try {
      const [s, e] = await Promise.all([readStockSheet(f), desk("emptyDesigns")]);
      setSheet(s); setEmpty(e.codes); setSkip(new Set());
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const download = async () => {
    if (!sheet || !plan) return;
    setBusy(true);
    try {
      const url = URL.createObjectURL(await writeStockSheet(sheet, plan));
      const a = document.createElement("a");
      a.href = url; a.download = `Meesho-Stock-${new Date().toLocaleDateString("en-CA")}.xlsx`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setPending(plan.settled);
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const uploaded = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      for (let i = 0; i < pending.length; i += 400) await desk("sheetUploaded", { pieces: pending.slice(i, i + 400) });
      toast.success("Marked as uploaded");
      setPending(null); setSheet(null); setZeroText(""); setSetText("");
      onChanged();
    } catch (e) { fail(e); } finally { setBusy(false); }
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

  const waiting = pieces.filter((p) => p.delta !== 0).length;
  return (
    <Card>
      <CardHeader><CardTitle>Meesho stock sheet</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">
          {waiting ? `${waiting} returned ${waiting === 1 ? "piece is" : "pieces are"} waiting for a sheet. ` : ""}
          Download a fresh inventory file from Meesho each time. The numbers are worked out from its current stock, so an old file would undo today's sales.
        </p>
        <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-center hover:bg-muted/50">
          {busy && !sheet ? <LoaderIcon className="size-6 animate-spin" /> : <UploadIcon className="size-6" />}
          <span className="font-semibold">{sheet ? `${sheet.name} (${sheet.rows.length.toLocaleString("en-IN")} listings)` : "Choose Meesho's inventory file (.xlsx)"}</span>
          <input type="file" accept=".xlsx" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void open(f); }} />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <FieldLabel htmlFor="mz">Finished designs: set to 0</FieldLabel>
            <Input id="mz" value={zeroText} onChange={(e) => setZeroText(e.target.value)} placeholder="M-147, L-185" className="font-mono" />
            {typedCodes.length > 0 && <Button size="sm" variant="outline" className="mt-1" disabled={busy || wrong} onClick={() => void zeroSite()}>Set them to 0 on the website too</Button>}
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor="ms">Restocked designs: set stock</FieldLabel>
            <Input id="ms" value={setText} onChange={(e) => setSetText(e.target.value)} placeholder="R-17=10, M-135=5" className="font-mono" />
            <p className="text-xs text-muted-foreground">Applies to every phone of that design.</p>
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

        {plan && (
          <div className="space-y-3 rounded-xl border-2 p-4">
            <ul className="space-y-1 text-sm">
              <li><b>{plan.added}</b> returned {plan.added === 1 ? "piece" : "pieces"} added</li>
              <li><b>{plan.removed}</b> sold or removed {plan.removed === 1 ? "piece" : "pieces"} taken off</li>
              <li><b>{plan.zeroed.toLocaleString("en-IN")}</b> listings of finished designs lowered</li>
              <li><b>{plan.restocked.toLocaleString("en-IN")}</b> listings of restocked designs set</li>
            </ul>
            {plan.notFound.length > 0 && (
              <div className="text-sm text-amber-800"><p className="font-medium">Not in this file, so not changed:</p>{plan.notFound.map((p) => <p key={p.id} className="break-all font-mono text-xs">{p.sku}</p>)}</div>
            )}
            <Button className="h-11" disabled={busy || wrong || (!plan.changes.size && !plan.settled.length)} onClick={() => void download()}><DownloadIcon className="mr-2 size-4" /> Download sheet</Button>
          </div>
        )}

        {pending && (
          <div className="space-y-2 rounded-xl border-2 border-brand bg-brand/5 p-4">
            <p className="font-bold">Upload the downloaded sheet on Meesho</p>
            <p className="text-sm">Then press the button, or the same pieces will be added again in the next sheet.</p>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void uploaded()}>I uploaded it on Meesho</Button>
              <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>I won't use that sheet</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Settings ────────────────────────────────────────────────────────────────

function SettingsCard({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const [on, setOn] = useState(settings.clearanceOn);
  const [matte, setMatte] = useState(String(settings.priceMatte));
  const [three, setThree] = useState(String(settings.price3d));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await desk("saveSettings", { clearanceOn: on, priceMatte: Number(matte), price3d: Number(three) }); toast.success("Saved"); onSaved(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Settings</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm font-medium"><Checkbox checked={on} onCheckedChange={(v) => setOn(v === true)} /> Put sellable returns on Clearance too</label>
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
            <TabsTrigger value="labels">Labels</TabsTrigger>
            <TabsTrigger value="pieces">Pieces ({state.pieces.filter((p) => p.status === "ready").length})</TabsTrigger>
            <TabsTrigger value="sheet">Stock sheet</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          <TabsContent value="scan"><ScanReturn settings={state.settings} onSaved={load} /></TabsContent>
          <TabsContent value="labels"><Labels onSaved={load} /></TabsContent>
          <TabsContent value="pieces"><Pieces pieces={state.pieces} onChanged={load} /></TabsContent>
          <TabsContent value="sheet"><StockSheet pieces={state.pieces} onChanged={load} /></TabsContent>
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
