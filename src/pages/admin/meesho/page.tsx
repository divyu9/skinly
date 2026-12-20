import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CheckCircle2Icon, ChevronLeftIcon, ChevronRightIcon, DownloadIcon, LoaderIcon, ScanLineIcon, SearchIcon, TrashIcon } from "lucide-react";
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
import { loadCatalogue } from "@/lib/catalogue.ts";
import { searchRows } from "@/lib/search-match";
import { desk, DropZone, fail, lastSeen, Photo, when } from "./common.tsx";
import { compareStock, isLinked, levelFor, linkByName, meeshoNames, planSheet, readLabelPdf, readName, readReturnsCsv, setLinks, type Label, type Links, type Plan, type Sheet, type Unknown } from "./files.ts";
import { finishedCodes, mustZero, notIn, planAll, tidyCode, useStockFile, type StockFile } from "./use-stock-file.ts";
import { putBack, skinsLeft, useDesignStock, type DesignStock, type Shelf } from "./use-design-stock.ts";
import { StockEdit } from "./StockEdit.tsx";
import { LinkSku } from "./LinkSku.tsx";
import { Expected, type Mark } from "./Expected.tsx";
import { signal } from "./beep.ts";
import { Insights } from "./Insights.tsx";
import { LabelProduct, saleText } from "./LabelRow.tsx";
import { ThankCards } from "./ThankCards.tsx";
import { byDay, DayLog } from "./DayLog.tsx";
import { PackingList } from "./PackingList.tsx";
import { DesignNames, NamesKey, PlanList } from "./PlanList.tsx";
import { ScanReturn, type OnSave } from "./ScanReturn.tsx";
import { returnKey, useScanIndex, type ScanIndex } from "./scan-index.ts";
import { useSaveQueue, type Failed } from "./save-queue.ts";

/**
 * Admin › Meesho (functions/src/meesho.ts): the day's labels in, returned
 * parcels scanned, sellable pieces on Meesho's stock sheet and on Clearance.
 * Scanning is done on a phone, or on the computer with a phone as its scanner
 * (remote.ts); labels and sheets on the computer.
 */
type Piece = {
  id: string; sku: string; design: string; name: string; brand: string; model: string; image: string; awb: string; orderNo: string;
  scannedAt: number; status: string; meesho: boolean; onMeesho: boolean; want: boolean; delta: number; soldAwb: string;
  clearance: { status: string; price: number; held: boolean } | null;
};
type Settings = { clearanceOn: boolean; drawStock: boolean; priceMatte: number; price3d: number; keepEach?: number };
const KEEP_EACH = 2;
type Totals = { all: number } & Record<string, number>;
type State = { pieces: Piece[]; settings: Settings; totals?: Totals };

// ── Labels ──────────────────────────────────────────────────────────────────

function Labels({ stock, shelf, index, onLink, onSaved, onPending }: { stock: ReactNode; shelf: Shelf; index: ScanIndex; onLink: (l: Links) => Promise<void>; onSaved: () => void; onPending: (p: boolean) => void }) {
  const [labels, setLabels] = useState<Label[]>([]);
  const [source, setSource] = useState<"labels" | "returns_report">("labels");
  const [old, setOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const [drawn, setDrawn] = useState<Array<{ code: string; unit: string; before: number; after: number }>>([]);
  const [saved, setSaved] = useState<{ added: number; already: number; what: string } | null>(null);
  const [error, setError] = useState("");
  // The label PDFs just read: the thank-you cards are made from the same files, before or after Save.
  const [pdfs, setPdfs] = useState<{ files: File[]; n: number }>({ files: [], n: 0 });
  const pending = labels.length > 0;
  useEffect(() => {
    onPending(pending);
    if (!pending) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [pending, onPending]);
  const bad = labels.filter((l) => !l.awb || !l.lines.length);
  const good = labels.filter((l) => l.awb && l.lines.length);
  // SKUs that are only a number, and nobody has said yet what they are.
  const ask = new Map<string, { title: string; device: string }>();
  for (const l of good) for (const x of l.lines) if (!isLinked(x.sku)) ask.set(x.sku, readName(l.title || ""));

  const choose = async (files: File[]) => {
    setBusy(true); setDrawn([]); setSaved(null); setError(""); setPdfs((p) => ({ files: [], n: p.n }));
    try {
      const csv = files.filter((f) => /\.csv$/i.test(f.name)), pdf = files.filter((f) => /\.pdf$/i.test(f.name));
      if (csv.length && pdf.length) throw new Error("Choose label PDFs or the returns CSV, not both together");
      if (!csv.length && !pdf.length) throw new Error("Choose Meesho's label PDF, or the returns report as CSV");
      const out: Label[] = [];
      for (const f of csv.length ? csv : pdf) out.push(...(csv.length ? await readReturnsCsv(f) : await readLabelPdf(f)));
      setSource(csv.length ? "returns_report" : "labels");
      setLabels(out);
      if (!csv.length && out.some((l) => l.awb)) setPdfs((p) => ({ files: pdf, n: p.n + 1 }));
      if (!out.length) toast.error("Nothing found in that file");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true); setError("");
    let added = 0, already = 0;
    try {
      for (let i = 0; i < good.length; i += 50) {
        const r = await desk("importLabels", { labels: good.slice(i, i + 50).map(({ awb, lines, page, ret, sale }) => ({ awb, lines, page, ret, sale })), recordOnly: old, source });
        added += r.added; already += r.already;
        if (r.stock?.taken?.length) setDrawn((d) => [...d, ...r.stock.taken]);
        if (r.stockError) toast.error(r.stockError);
      }
      toast.success(`${added} saved${already ? `, ${already} were already here` : ""}`);
      setLabels([]);
      setSaved({ added, already, what: source === "labels" ? "label" : "return" });
    } catch (e: any) { fail(e); setError(e?.message || "Something went wrong"); } finally { setBusy(false); setVersion((v) => v + 1); onSaved(); }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader><CardTitle>Upload labels</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">Upload the label PDFs you download from Meesho each day. Saved: AWB, SKU, quantity, order number, order date, amount and COD or prepaid. Never the customer's name, phone or address. The returns report (CSV) also works, for returns that carry a new AWB.</p>
          <DropZone accept=".pdf,.csv" multiple busy={busy} onFiles={(f) => void choose(f)}>
            <span className="font-semibold">Choose label PDFs or the returns CSV</span>
            <span className="hidden text-xs text-muted-foreground md:block">or drop them here</span>
          </DropZone>

          {saved && (
            <div role="status" className="flex gap-3 rounded-xl border-2 border-green-600 bg-green-50 p-4 text-green-950">
              <CheckCircle2Icon className="size-6 shrink-0 text-green-700" />
              <div>
                <p className="text-lg font-bold">Saved: {saved.added + saved.already} {saved.what}{saved.added + saved.already === 1 ? "" : "s"}</p>
                {saved.already > 0 && <p className="text-sm">{saved.already} {saved.already === 1 ? "was" : "were"} here before, so no stock was taken again for {saved.already === 1 ? "it" : "them"}.</p>}
                <p className="text-sm">{saved.what === "label" ? "The labels are stored. Next, download Meesho's new stock sheet below and upload it there." : "Nothing more to press. You can open another tab or close this page."}</p>
              </div>
            </div>
          )}

          {saved?.what === "label" && stock}

          {pdfs.files.length > 0 && <ThankCards key={pdfs.n} files={pdfs.files} />}

          {labels.length > 0 && (
            <div className="space-y-3">
              <div role="alert" className={`rounded-xl border-2 p-4 ${error ? "border-red-600 bg-red-50 text-red-950" : "border-amber-500 bg-amber-50 text-amber-950"}`}>
                <p className="text-lg font-bold">{busy ? "Saving…" : error ? "Could not save all of them" : "Not saved yet"}</p>
                <p className="text-sm">{busy ? "Keep this page open." : error ? `${error}. Press Save again: nothing is counted twice.` : "Check the list, then press Save below it."}</p>
              </div>
              <p className="text-sm font-semibold">{good.length} read{bad.length ? `, ${bad.length} could not be read` : ""}</p>
              {bad.map((l, i) => <p key={i} className="text-sm text-destructive">{l.page}: no {!l.awb ? "AWB" : "SKU"} found</p>)}
              {[...ask].map(([sku, n]) => <LinkSku key={sku} unknown={{ title: n.title, skus: [{ sku, device: n.device }] }} shelf={shelf} onLink={onLink} />)}
              <div className="max-h-[60vh] divide-y overflow-y-auto rounded-lg border">
                {good.map((l, i) => (
                  <div key={i} className="space-y-2 p-3 text-sm">
                    <p className="flex flex-wrap items-baseline gap-x-3"><span className="break-all font-mono font-bold">{l.awb}</span><span>{saleText(l.sale)}</span></p>
                    {l.lines.map((x, n) => <LabelProduct key={n} sku={x.sku} qty={x.qty} shelf={shelf} look={index.find(l.awb)?.parcel.look?.find((k) => k.sku === x.sku)}>{x.orderNo && <p className="break-all text-xs text-muted-foreground">Order {x.orderNo}</p>}</LabelProduct>)}
                  </div>
                ))}
              </div>
              {source === "labels" && (
                <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={old} onCheckedChange={(v) => setOld(v === true)} /> These are old orders, already shipped. Only remember their AWBs: no ready pieces and no stock are used for them.</label>
              )}
              <div className="flex gap-2">
                <Button className="h-11" disabled={busy || !good.length || ask.size > 0} onClick={() => void save()}>{busy ? "Saving…" : `Save ${good.length}`}</Button>
                <Button className="h-11" variant="outline" disabled={busy} onClick={() => setLabels([])}>Cancel</Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <PackingList version={version} index={index} shelf={shelf} />

      {drawn.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Taken off the website's stock</CardTitle></CardHeader>
          <CardContent className="text-sm">
            {drawn.map((d, i) => (
              <p key={i} className={d.after <= 0 ? "font-semibold text-destructive" : ""}>
                <span className="font-mono">{d.code}</span>: {d.before} → {d.after} {d.unit === "sheets" ? "sheets" : "m"}{d.after <= 0 ? " (finished: the next Meesho sheet sets it to 0)" : ""}
              </p>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ── Pieces ──────────────────────────────────────────────────────────────────

const STATUS: Record<string, string> = { ready: "Ready", sold_meesho: "Sold on Meesho", sold_clearance: "Sold on Clearance", damaged: "Damaged", removed: "Removed" };

/** Pieces by SKU, design, phone, or part of an AWB or order number. */
function findPieces<T extends Pick<Piece, "sku" | "design" | "name" | "brand" | "model" | "awb" | "orderNo" | "soldAwb">>(pieces: T[], q: string): T[] {
  if (!q.trim()) return pieces;
  const code = q.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (/^[A-Z]{0,4}\d{6,}$/.test(code)) return pieces.filter((p) => [p.awb, p.orderNo, p.soldAwb, p.sku].some((x) => (x || "").toUpperCase().replace(/[^A-Z0-9]/g, "").includes(code)));
  const what = (p: T) => `${p.sku} ${p.design} ${p.name} ${p.brand} ${p.model}`;
  return searchRows(pieces, q, (p) => `${p.design} ${p.name} ${p.model}`, what);
}

function Pieces({ pieces, totals, onChanged }: { pieces: Piece[]; totals?: Totals; onChanged: () => void }) {
  const [show, setShow] = useState("ready");
  const [q, setQ] = useState("");
  const found = useMemo(() => findPieces(pieces, q), [pieces, q]);
  const rows = show === "all" ? found : found.filter((p) => p.status === show);
  // The list holds the latest; without a search the server's counts are the whole truth.
  const count = (k: string) => Math.max(k === "all" ? found.length : found.filter((p) => p.status === k).length, q.trim() ? 0 : totals?.[k] || 0);
  const STATES = Object.entries(STATUS);
  const remove = async (p: Piece) => {
    if (!window.confirm(`Remove ${p.sku}? It also comes off Clearance, and the next Meesho sheet takes it out.`)) return;
    try { await desk("removePiece", { id: p.id }); toast.success("Removed"); onChanged(); } catch (e) { fail(e); }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Returned pieces</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, design, phone or AWB" aria-label="Search pieces" autoCorrect="off" spellCheck={false} className="h-12 pl-10" />
        </div>
        <div className="rounded-xl border-2 p-4">
          <p className="flex items-baseline gap-2"><b className="text-3xl tabular-nums">{count("all")}</b> <span className="font-semibold">{q.trim() ? "match your search" : count("all") === 1 ? "piece came back in all" : "pieces came back in all"}</span></p>
          <p className="text-sm text-muted-foreground">{[`${count("ready")} can be sold again`, ...STATES.filter(([k]) => k !== "ready" && count(k)).map(([k, l]) => `${count(k)} ${l.charAt(0).toLowerCase()}${l.slice(1)}`)].join(", ")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {[["all", "All"], ...STATES].map(([k, label]) => (
            <Button key={k} size="sm" variant={show === k ? "default" : "outline"} onClick={() => setShow(k)}>{label} {count(k)}</Button>
          ))}
        </div>
        {q.trim() && rows.length > 0 && <p aria-live="polite" className="text-sm font-semibold">{rows.length} {rows.length === 1 ? "piece" : "pieces"} found</p>}
        {!rows.length && <p aria-live="polite" className="py-6 text-center text-sm text-muted-foreground">{!q.trim() ? "Nothing here yet." : found.length ? `None here, but ${STATES.filter(([k]) => count(k)).map(([k, l]) => `${count(k)} in ${l}`).join(", ")}.` : "No piece matches."}</p>}
        {rows.length > 0 && rows.length < count(show) && <p className="text-sm text-muted-foreground">Showing the latest {rows.length} of {count(show)}.</p>}
        <div className="divide-y">
          {rows.map((p) => (
            <div key={p.id} className="flex items-center gap-3 py-3">
              <Photo src={p.image} />
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-semibold">{p.name || p.sku}{p.model ? ` · ${p.brand} ${p.model}` : ""}</p>
                <p className="break-all font-mono text-xs text-muted-foreground">{p.sku}</p>
                <p className="text-xs text-muted-foreground">
                  {show === "all" && <b className={p.status === "damaged" ? "text-destructive" : "text-foreground"}>{STATUS[p.status] || p.status} · </b>}Back {when(p.scannedAt)}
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

function UploadedBox({ file, onChanged }: { file: StockFile; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!file.pending) return null;
  const done = async () => {
    setBusy(true);
    try { await file.uploaded(); toast.success("Marked as uploaded"); onChanged(); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const again = async () => { setBusy(true); try { await file.redownload(); } catch (e) { fail(e); } finally { setBusy(false); } };
  return (
    <div className="space-y-2 rounded-xl border-2 border-brand bg-brand/5 p-4">
      <p className="font-bold">Upload the sheet from {when(file.pending.at)} on Meesho</p>
      <p className="text-sm">Then press the button. It is how this page knows Meesho's new stock.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void done()}>I uploaded it on Meesho</Button>
        <Button variant="outline" disabled={busy} onClick={() => void again()}><DownloadIcon className="mr-2 size-4" /> Download it again ({Object.keys(file.pending.known).length.toLocaleString("en-IN")} changed {Object.keys(file.pending.known).length === 1 ? "row" : "rows"})</Button>
        <Button variant="outline" disabled={busy} onClick={() => void file.discard().catch(fail)}>I won't use that sheet</Button>
      </div>
    </div>
  );
}

/** Listings whose SKU is only a number and whose name settles nothing: they are left out of every sheet until answered. */
function AskSkus({ file, shelf, onLink }: { file: StockFile; shelf: Shelf; onLink: (l: Links) => Promise<void> }) {
  const [all, setAll] = useState(false);
  const ask = file.ask.filter((u) => u.skus.some((x) => !isLinked(x.sku)));
  if (!ask.length) return null;
  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold">{ask.length} {ask.length === 1 ? "question" : "questions"} about SKUs that are only numbers. Their stock isn't changed until you answer.</p>
      {(all ? ask : ask.slice(0, 2)).map((u) => <LinkSku key={u.title} unknown={u} shelf={shelf} onLink={onLink} />)}
      {!all && ask.length > 2 && <Button variant="outline" className="h-11" onClick={() => setAll(true)}>Show the other {ask.length - 2}</Button>}
    </div>
  );
}

function FilePicker({ file, busy, onPick }: { file: StockFile; busy: boolean; onPick: (f: File) => void }) {
  const s = file.saved;
  if (s === undefined) return <p className="flex items-center gap-2 text-sm"><LoaderIcon className="size-4 animate-spin" /> Getting Meesho's inventory file…</p>;
  return (
    <div className="space-y-2">
    {file.error && <p className="text-sm text-destructive">{file.error}</p>}
    {!s && <p role="alert" className="rounded-xl border-2 border-red-600 bg-red-50 p-3 text-sm text-red-950"><b>No sheet can be made yet: Meesho's inventory file is missing.</b> Download it on Meesho (Inventory, Bulk Stock Update) and choose it here. After that every browser and phone has it.</p>}
    <DropZone accept=".xlsx" busy={busy} onFiles={(f) => onPick(f[0])}>
      <span className="text-sm font-semibold">{s ? "Change the inventory file" : "Choose Meesho's inventory file (.xlsx)"}</span>
      {s && <span className="text-xs text-muted-foreground">Using {s.name} from {when(s.at)}. Change it when you add listings, or change stock on Meesho yourself.</span>}
    </DropZone>
    </div>
  );
}

// ── Returns, day by day ─────────────────────────────────────────────────────

const meeshoState = (p: Piece) => (p.status !== "ready" ? (p.onMeesho ? "Comes off in next sheet" : "—") : !p.meesho ? "Not listed" : p.onMeesho ? "Stock updated" : "In next sheet");
const clearanceState = (p: Piece) => (!p.clearance || p.clearance.status === "removed" ? "—" : p.clearance.status === "sold" ? "Sold" : `₹${p.clearance.price}`);
const returnsSub = (ps: Piece[]) => { const bad = ps.filter((p) => p.status === "damaged").length; return [ps.length > bad && `${ps.length - bad} sellable`, bad && `${bad} damaged`].filter(Boolean).join(", "); };
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const isoDay = (d: Date) => d.toLocaleDateString("en-CA");

/** One button: what Meesho's stock should be now, as a sheet to upload there. In Returns, and after labels are saved. */
function StockUpdate({ pieces, file, shelf, onLink, refresh, onChanged, settings, saving }: { pieces: Piece[]; file: StockFile; shelf: Shelf; onLink: (l: Links) => Promise<void>; refresh: () => Promise<State>; onChanged: () => void; settings: Settings; saving: number }) {
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ plan: Plan; sheet: Sheet } | null>(null);
  const each = settings.keepEach || KEEP_EACH;
  const make = async (f?: File) => {
    if (!shelf.list) { toast.error(shelf.error || "The website's stock is still loading. Try again in a moment."); return; }
    setBusy(true);
    try {
      // Never from the copy shown at opening: a phone may have added a return since.
      const [{ sheet, empty }, now] = await Promise.all([file.open(f), refresh()]);
      const p = planAll(sheet, empty, now.pieces, compareStock(sheet, (d) => shelf.byKey.get(d)).refill, (d) => levelFor(skinsLeft(shelf.byKey.get(d)), now.settings.keepEach || KEEP_EACH));
      setMade({ plan: p, sheet });
      if (!p.changes.size && !p.settled.length) { toast.info("Meesho's stock is already right. Nothing to upload."); return; }
      await file.download(sheet, p);
      toast.success("Sheet downloaded. Upload it on Meesho.");
    } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const waiting = pieces.filter((p) => p.delta !== 0).length;
  return (
    <Card>
      <CardHeader><CardTitle>Meesho stock update</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{waiting ? `${waiting} ${waiting === 1 ? "change is" : "changes are"} waiting, from every day so far.` : "No returned pieces are waiting."} In the same sheet, designs finished on the website go to 0, and every phone of a design you have goes up to {each}, so one order doesn't take it off sale. When {each} or fewer skins are left, all its phones come down to 1.</p>
        {file.pending ? <><UploadedBox file={file} onChanged={() => { setMade(null); onChanged(); }} />
          <div className="space-y-1"><Button variant="outline" className="h-11" disabled={busy || saving > 0} onClick={() => void make()}>{busy ? <LoaderIcon className="mr-2 size-4 animate-spin" /> : <DownloadIcon className="mr-2 size-4" />} Something changed? Download a new sheet</Button><p className="text-xs text-muted-foreground">It has the old changes too. Upload the new one instead.</p></div></>
          : file.saved ? <Button className="h-12 w-full sm:w-auto" disabled={busy || saving > 0} onClick={() => void make()}>{busy ? <LoaderIcon className="mr-2 size-4 animate-spin" /> : <DownloadIcon className="mr-2 size-4" />} Download Meesho stock sheet</Button>
            : <FilePicker file={file} busy={busy} onPick={(f) => void make(f)} />}
        <AskSkus file={file} shelf={shelf} onLink={onLink} />
        {made && <PlanList plan={made.plan} sheet={made.sheet} shelf={shelf} />}
      </CardContent>
    </Card>
  );
}

function Returns({ pieces, file, shelf, onLink, refresh, onHere, onChanged, index, settings, marks, onMark, onSave, saving }: { saving: number; index: ScanIndex; settings: Settings; marks: Record<string, Mark | null>; onMark: (awb: string, m: Mark | null) => void; onSave: OnSave; onHere: (awb: string) => void; pieces: Piece[]; file: StockFile; shelf: Shelf; onLink: (l: Links) => Promise<void>; refresh: () => Promise<State>; onChanged: () => void }) {
  const [day, setDay] = useState(() => dayStart(new Date()));
  const [rows, setRows] = useState<Piece[] | null>(null);
  // The 30 days up to `day`; a date chosen in the box also opens that date.
  const [picked, setPicked] = useState("");
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate() - 29).getTime();
  const move = (n: number) => { setPicked(""); setDay((d) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n), now = dayStart(new Date()); return x > now ? now : x; }); };
  const today = isoDay(day) === isoDay(new Date());

  // `pieces` changes after every save, so the days are read again with it.
  useEffect(() => {
    let alive = true;
    const key = `returns-${day.getTime()}`;
    setRows(lastSeen.get(key) || null);
    desk("returns", { from, to: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() })
      .then((r) => { lastSeen.set(key, r.pieces); if (alive) setRows(r.pieces); })
      .catch((e) => { if (alive) { setRows((x) => x || []); fail(e); } });
    return () => { alive = false; };
  }, [day, from, pieces]);

  const good = rows?.filter((p) => p.status !== "damaged").length || 0;
  return (
    <div className="space-y-4">
      <Expected version={pieces} file={file} shelf={shelf} index={index} settings={settings} marks={marks} onMark={onMark} onSave={onSave} onHere={onHere} />

      <StockUpdate pieces={pieces} file={file} shelf={shelf} onLink={onLink} refresh={refresh} onChanged={onChanged} settings={settings} saving={saving} />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle>Returns by day, {new Date(from).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} to {day.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</CardTitle>
            <div className="flex items-center gap-1">
              <Button size="icon" variant="outline" aria-label="30 days before" onClick={() => move(-30)}><ChevronLeftIcon className="size-4" /></Button>
              <Input type="date" aria-label="Go to a day" className="w-40" max={isoDay(new Date())} value={picked || isoDay(day)} onChange={(e) => { if (e.target.value) setPicked(e.target.value); if (e.target.value) setDay(dayStart(new Date(`${e.target.value}T00:00`))); }} />
              <Button size="icon" variant="outline" aria-label="Next 30 days" disabled={today} onClick={() => move(30)}><ChevronRightIcon className="size-4" /></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!rows ? <Skeleton className="h-32 w-full" /> : !rows.length ? <p className="py-6 text-center text-sm text-muted-foreground">No returns were scanned in these 30 days.</p> : (
            <>
              <p className="mb-3 text-sm font-semibold">{rows.length} {rows.length === 1 ? "piece" : "pieces"}: {good} sellable, {rows.length - good} damaged</p>
              <DayLog key={`${isoDay(day)} ${picked}`} opened={picked} days={byDay(rows, (p) => p.scannedAt)} unit={["piece", "pieces"]} sub={returnsSub}>
                {(list) => <>
              <div className="divide-y md:hidden">
                {list.map((p) => (
                  <div key={p.id} className="flex gap-3 py-3 text-sm">
                    <Photo src={p.image} className="size-20" />
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-semibold">{p.name || p.sku}{p.model ? ` · ${p.brand} ${p.model}` : ""}</p>
                      <p className="break-all font-mono text-xs">{p.sku}</p>
                      <p className="break-all font-mono text-xs text-muted-foreground">{p.awb}</p>
                      <p><b className={p.status === "damaged" ? "text-destructive" : ""}>{p.status === "ready" ? "Sellable" : STATUS[p.status] || p.status}</b> · {new Date(p.scannedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</p>
                      <p className="text-muted-foreground">Meesho: {meeshoState(p)}. Clearance: {clearanceState(p)}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>Time</th><th>Photo</th><th>Item</th><th>AWB and order</th><th>Condition</th><th>Meesho</th><th>Clearance</th></tr></thead>
                  <tbody className="divide-y">
                    {list.map((p) => (
                      <tr key={p.id} className="align-top [&>td]:px-2 [&>td]:py-3">
                        <td className="whitespace-nowrap tabular-nums">{new Date(p.scannedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}</td>
                        <td><Photo src={p.image} className="size-14" /></td>
                        <td className="min-w-48"><span className="font-semibold">{p.name || p.sku}</span>{p.model && <span className="block">{p.brand} {p.model}</span>}<span className="block break-all font-mono text-xs text-muted-foreground">{p.sku}</span></td>
                        <td className="font-mono text-xs">{p.awb || "—"}{p.orderNo && <span className="block text-muted-foreground">{p.orderNo}</span>}</td>
                        <td className="whitespace-nowrap">{p.status === "ready" ? "Sellable" : STATUS[p.status] || p.status}</td>
                        <td className="whitespace-nowrap">{meeshoState(p)}</td>
                        <td className="whitespace-nowrap">{clearanceState(p)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
                </>}
              </DayLog>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ── Stock sheet, with designs typed in ──────────────────────────────────────

const parseCodes = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(tidyCode);

function StockSheet({ settings, pieces, fresh, file, shelf, onLink, linked, onChanged }: { settings: Settings; pieces: Piece[]; fresh: boolean; file: StockFile; shelf: Shelf; onLink: (l: Links) => Promise<void>; linked: number; onChanged: () => void }) {
  const [data, setData] = useState<{ sheet: Sheet; empty: string[] } | null>(null);
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [zeroText, setZeroText] = useState("");
  const [setText, setSetText] = useState("");
  const [busy, setBusy] = useState(false);

  const each = settings.keepEach || KEEP_EACH;
  const typed = useMemo(() => parseCodes(zeroText), [zeroText]);
  const sets = useMemo(() => setText.split(/[\s,]+/).filter(Boolean).map((x) => {
    const [c, q] = x.split("="); const code = tidyCode(c || "");
    return code && /^\d{1,4}$/.test(q || "") ? { code, qty: Number(q) } : null;
  }), [setText]);
  const wrong = typed.includes(null) || sets.includes(null);
  const typedCodes = useMemo(() => typed.filter((c): c is string => !!c), [typed]);
  const setCodes = useMemo(() => sets.filter((s): s is { code: string; qty: number } => !!s), [sets]);

  const names = useMemo(() => (data ? meeshoNames(data.sheet) : null), [data]);
  const offers = useMemo(() => (data ? mustZero(data.sheet, shelf.list ? finishedCodes(shelf.list) : data.empty, pieces) : []), [data, shelf.list, pieces]);
  const plan = useMemo(() => {
    if (!data || !shelf.list) return null;
    const zero = [...offers.filter((c) => !skip.has(c)), ...typedCodes].filter((c) => !setCodes.some((s) => s.code === c));
    return planSheet(data.sheet, pieces, zero, setCodes, compareStock(data.sheet, (d) => shelf.byKey.get(d)).refill, (d) => levelFor(skinsLeft(shelf.byKey.get(d)), each));
  }, [data, shelf, pieces, offers, skip, typedCodes, setCodes, each]);

  // A sheet waits to be marked as uploaded, and something changed after it was made.
  const newer = plan && file.pending ? notIn(file.pending, plan) : 0;

  const open = useCallback(async (f?: File) => {
    setBusy(true);
    try { setData(await file.open(f)); setSkip(new Set()); } catch (e) { fail(e); } finally { setBusy(false); }
  }, [file.open]);
  // The saved file opens by itself; again after an upload is marked, which changes it.
  useEffect(() => { if (file.saved) void open(); }, [file.saved, open, linked]);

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
        <AskSkus file={file} shelf={shelf} onLink={onLink} />
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <FieldLabel htmlFor="mz">Finished designs: set to 0</FieldLabel>
            <Input id="mz" value={zeroText} onChange={(e) => setZeroText(e.target.value)} placeholder="M-147, L-185" className="font-mono" />
            {typedCodes.length > 0 && <Button size="sm" variant="outline" className="mt-1" disabled={busy || wrong} onClick={() => void zeroSite()}>Set them to 0 on the website too</Button>}
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor="ms">Restocked designs: set stock on Meesho</FieldLabel>
            <Input id="ms" value={setText} onChange={(e) => setSetText(e.target.value)} placeholder="R-17=10, M-135=5" className="font-mono" />
            <p className="text-xs text-muted-foreground">Applies to every phone of that design. This is Meesho only: to add sheets to the website as well, use the Skinly stock tab.</p>
          </div>
        </div>
        {wrong && <p className="text-sm text-destructive">Write codes like M-147, and restocks like R-17=10.</p>}

        {offers.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Finished on the website but still on sale on Meesho. Ticked ones go to 0.</p>
            <NamesKey />
            <div className="space-y-1">
              {offers.map((c) => (
                <label key={c} className="flex min-h-9 items-center gap-2">
                  <Checkbox checked={!skip.has(c)} onCheckedChange={(v) => setSkip((s) => { const n = new Set(s); if (v === true) n.delete(c); else n.add(c); return n; })} /> <DesignNames design={c} meesho={names?.get(c)} skinly={shelf.byKey.get(c)?.name} />
                </label>
              ))}
            </div>
          </div>
        )}

        {plan && (!file.pending || newer > 0) && (
          <div className="space-y-3 rounded-xl border-2 p-4">
            {file.pending && <p className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950"><b>{newer} {newer === 1 ? "listing has" : "listings have"} changed since the sheet from {when(file.pending.at)}.</b> Download a new one and upload that: it has the old changes too, so the earlier sheet is not needed.</p>}
            {data && <PlanList plan={plan} sheet={data.sheet} shelf={shelf} />}
            <Button className="h-11" disabled={busy || wrong || !fresh || (!plan.changes.size && !plan.settled.length)} onClick={() => void download()}><DownloadIcon className="mr-2 size-4" /> {file.pending ? "Download new sheet" : "Download sheet"}</Button>
          </div>
        )}
        <UploadedBox file={file} onChanged={() => { setZeroText(""); setSetText(""); onChanged(); }} />
      </CardContent>
    </Card>
  );
}

// ── The shelf: Skinly's own stock beside Meesho's ────────────────────────────

const LOW: Record<"sheets" | "m", number> = { sheets: 2, m: 1 };

export function ShelfStock({ shelf, file, pieces, onSheet }: { shelf: Shelf; file: StockFile; pieces: Piece[]; onSheet: () => void }) {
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

  const meesho = useMemo(() => (sheet && shelf.list ? compareStock(sheet, (d) => shelf.byKey.get(d)) : null), [sheet, shelf]);
  const ready = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pieces) if (p.status === "ready" && p.design) { const k = tidyCode(p.design) || p.design; m.set(k, (m.get(k) || 0) + 1); }
    return m;
  }, [pieces]);
  if (shelf.error) return <p className="text-sm text-destructive">{shelf.error}</p>;
  if (!shelf.list) return <Skeleton className="h-64 w-full" />;

  const check = new Set(meesho?.offMeesho || []);
  // Finished here, still for sale on Meesho: only the stock sheet can take them off there.
  const toZero = sheet ? mustZero(sheet, finishedCodes(shelf.list), pieces) : [];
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

  const back = async (d: DesignStock) => {
    setBusy(true);
    try { await putBack(d); toast.success(`${d.code} goes back on sale on Meesho with the next stock sheet`); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const fix = (d: DesignStock) => check.has(d.key) && (
    <div className="mt-1 flex flex-wrap gap-1 md:mt-0 md:justify-end">
      <Button size="sm" variant="outline" className="h-10 md:h-8" disabled={busy} onClick={() => void zero([d.code])}>Set website to 0</Button>
      <Button size="sm" variant="outline" className="h-10 md:h-8" disabled={busy} onClick={() => void back(d)}>Put back on Meesho</Button>
    </div>
  );

  return (
    <Card>
      <CardHeader><CardTitle>Skinly stock, live</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">One sheet makes one skin for any phone. It comes off here when goskinly.com sells it or a Meesho label is uploaded. New sheets came, or the count is wrong? Change it here and press Save: the website follows at once, and Meesho with the next stock sheet.{!meesho && " Choose Meesho's inventory file in Returns once to see Meesho's side here."}</p>
        {file.saved === null && (
          <div role="alert" className="space-y-2 rounded-xl border-2 border-red-600 bg-red-50 p-4 text-sm text-red-950">
            <p><b>Meesho's inventory file is missing, so no stock sheet can be made.</b> A design set to 0 here stays on sale on Meesho.</p>
            <Button className="h-11" onClick={onSheet}>Choose it in Stock sheet</Button>
          </div>
        )}
        {toZero.length > 0 && (
          <div role="status" className="space-y-2 rounded-xl border-2 border-red-600 bg-red-50 p-4 text-sm text-red-950">
            <p className="font-semibold">{toZero.length} finished {toZero.length === 1 ? "design is" : "designs are"} still on sale on Meesho: {toZero.slice(0, 12).join(", ")}{toZero.length > 12 ? "…" : ""}</p>
            <p>{file.pending ? `If they are not in the sheet from ${when(file.pending.at)}, Stock sheet gives you a new one.` : "Meesho changes only when you upload the sheet there."}</p>
            <Button className="h-11" onClick={onSheet}>Open Stock sheet</Button>
          </div>
        )}
        {check.size > 0 && (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
            <p className="font-semibold">{check.size} {check.size === 1 ? "design is" : "designs are"} at 0 on Meesho, but the website still sells {check.size === 1 ? "it" : "them"}.</p>
            <p>If the sheets are really finished, set the website to 0. If you do have them, press Put back on Meesho beside the design: they go on sale with the next stock sheet.</p>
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
          <div className="divide-y md:hidden">
            {rows.map((d) => {
              const m = meesho?.count.get(d.key);
              return (
                <div key={`${d.unit}-${d.code}`} className="flex items-center gap-3 py-3 text-sm">
                  <Photo src={photos.get(d.key) || d.image} className="size-14" />
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-base font-bold">{d.code}</p>
                    <p className="truncate text-xs text-muted-foreground">{d.name}</p>
                    <p className="text-xs">{m ? `Meesho ${m.live} of ${m.listings} on sale` : "Not on Meesho"}{ready.get(d.key) ? ` · ${ready.get(d.key)} ready` : ""}</p>
                    <div className="mt-2"><StockEdit d={d} low={d.left <= LOW[d.unit]} onMeesho={!!m} /></div>
                    {fix(d)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {rows.length > 0 && (
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>Design</th><th className="!text-right">Skinly stock</th><th>Meesho phones on sale</th><th>Ready pieces</th><th /></tr></thead>
              <tbody className="divide-y">
                {rows.map((d) => {
                  const m = meesho?.count.get(d.key);
                  return (
                    <tr key={`${d.unit}-${d.code}`} className="[&>td]:px-2 [&>td]:py-2">
                      <td><div className="flex min-w-48 items-center gap-3"><Photo src={photos.get(d.key) || d.image} className="size-12" /><div><span className="font-mono font-bold">{d.code}</span><span className="block text-xs text-muted-foreground">{d.name}</span></div></div></td>
                      <td className="whitespace-nowrap text-right"><StockEdit d={d} low={d.left <= LOW[d.unit]} onMeesho={!!m} /></td>
                      <td className="whitespace-nowrap tabular-nums">{m ? `${m.live} of ${m.listings}` : "—"}</td>
                      <td className="tabular-nums">{ready.get(d.key) || "—"}</td>
                      <td className="text-right">{fix(d)}</td>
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
  const [each, setEach] = useState(String(settings.keepEach || KEEP_EACH));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await desk("saveSettings", { clearanceOn: on, drawStock: draw, priceMatte: Number(matte), price3d: Number(three), keepEach: Number(each) }); toast.success("Saved"); onSaved(); }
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
        <div className="space-y-1"><FieldLabel htmlFor="ke">Stock to show on each phone on Meesho</FieldLabel><Input id="ke" inputMode="numeric" className="w-28" value={each} onChange={(e) => setEach(e.target.value.replace(/[^1-5]/g, "").slice(-1))} /><p className="text-sm text-muted-foreground">1 to 5. When that many skins or fewer are left of a design, all its phones go to 1 in the next sheet, and to 0 when it is finished.</p></div>
        <Button disabled={busy || !Number(matte) || !Number(three) || !Number(each)} onClick={() => void save()}>Save</Button>
      </CardContent>
    </Card>
  );
}

const TABS = ["scan", "labels", "returns", "pieces", "shelf", "sheet", "insights", "settings"];
const CACHE = "skinly_meesho_";
const store = (k: string, v: unknown) => { try { localStorage.setItem(CACHE + k, JSON.stringify(v)); } catch { /* full or private */ } };
function readCache(): { state: State; linksAt: number } {
  const get = (k: string) => { try { return JSON.parse(localStorage.getItem(CACHE + k) || "null"); } catch { return null; } };
  const s = get("state"), l = get("links");
  if (l?.links) setLinks(l.links);
  return {
    state: s?.pieces && s?.settings ? s : { pieces: [], settings: { clearanceOn: true, drawStock: true, priceMatte: 99, price3d: 149 } },
    linksAt: l?.links ? Number(l.at) : -1,
  };
}

export function MeeshoDesk() {
  // Opens with what it showed last time, then brings it up to date.
  const [first] = useState(readCache);
  const [state, setState] = useState<State>(first.state);
  const [fresh, setFresh] = useState(false);
  // ?tab=labels: the dashboard's Meesho buttons open the right tab.
  const [tab, setTab] = useState(() => { const t = new URLSearchParams(location.search).get("tab") || ""; return TABS.includes(t) ? t : "scan"; });
  const [error, setError] = useState("");
  const linksAt = useRef(first.linksAt);
  const [linked, setLinked] = useState(first.linksAt);
  const keepLinks = useCallback((l: Links, at: number) => {
    setLinks(l); linksAt.current = at; setLinked(at);
    store("links", { links: l, at });
  }, []);
  const refresh = useCallback(async (): Promise<State> => {
    const r = await desk("state", { linksAt: linksAt.current });
    if (r.links) keepLinks(r.links, r.linksAt);
    const s: State = { pieces: r.pieces, settings: r.settings, totals: r.totals };
    setState(s); setFresh(true); setError("");
    store("state", s);
    return s;
  }, [keepLinks]);
  const load = useCallback(() => { refresh().catch((e) => setError(e?.message || "Could not load")); }, [refresh]);
  useEffect(load, [load]);
  // The scan index asks the server every minute (scan-index.ts), which also keeps it awake.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [load]);
  const link = useCallback(async (links: Links) => {
    const r = await desk("saveLinks", { links });
    keepLinks(r.links, r.linksAt);
  }, [keepLinks]);
  const index = useScanIndex();
  const [marks, setMarks] = useState<Record<string, Mark | null>>({});
  const mark = useCallback((awb: string, m: Mark | null) => setMarks((x) => ({ ...x, [awb]: m })), []);
  const [refused, setRefused] = useState<Failed | null>(null);
  const queue = useSaveQueue(
    () => { load(); void index.refresh().catch(() => {}); },
    (f) => { signal("bad"); setRefused(f); if (f.payload.awb && !/already scanned/i.test(f.error)) { mark(f.payload.awb, null); index.mark(returnKey(f.payload.awb, f.payload.orderNos), null); } },
  );
  const save: OnSave = (label, payload, count) => {
    if (payload.awb) mark(payload.awb, { at: Date.now(), ...count });
    queue.add(label, payload);
  };
  const [request, setRequest] = useState<{ awb: string; n: number } | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const file = useStockFile(desk, link);
  const shelf = useDesignStock();

  return (
    <div className="mx-auto max-w-4xl space-y-4 md:space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold md:text-3xl"><ScanLineIcon className="size-7" /> Meesho</h1>
        <p className="mt-1 hidden text-sm text-muted-foreground md:block">Scan what came back, sell it again on Meesho and Clearance, and keep Meesho's stock right.</p>
      </div>
      {error && <div className="flex items-center gap-3 text-sm text-destructive">{error}<Button size="sm" variant="outline" onClick={load}>Try again</Button></div>}
        {queue.failed.map((f) => (
          <div key={f.id} role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-600 p-4 text-white">
            <div className="min-w-0"><p className="text-lg font-bold">Not saved: {f.payload.awb || "no AWB"}</p><p className="break-all font-mono text-sm">{f.label}</p><p className="text-sm">{f.error}</p></div>
            <div className="flex gap-2"><Button variant="outline" className="h-11 bg-white text-red-700" onClick={() => queue.retry(f)}>Try again</Button><Button variant="ghost" className="h-11 text-white" onClick={() => queue.dismiss(f)}>Remove</Button></div>
          </div>
        ))}
        {queue.waiting > 0 && <p aria-live="polite" className="fixed bottom-3 left-3 z-40 rounded-full border bg-background px-3 py-1.5 text-xs font-semibold shadow">Saving {queue.waiting}…</p>}
        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          {/* One row that slides on a phone. */}
          <TabsList className="h-auto w-full justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>button]:h-11 [&>button]:flex-none [&>button]:px-4 md:[&>button]:h-9 md:[&>button]:flex-1 md:[&>button]:px-2">
            <TabsTrigger value="scan">Scan return</TabsTrigger>
            <TabsTrigger value="labels">Labels and packing{unsaved && " (not saved)"}</TabsTrigger>
            <TabsTrigger value="returns">Returns</TabsTrigger>
            <TabsTrigger value="pieces">Pieces ({state.pieces.filter((p) => p.status === "ready").length})</TabsTrigger>
            <TabsTrigger value="shelf">Skinly stock</TabsTrigger>
            <TabsTrigger value="sheet">Stock sheet</TabsTrigger>
            <TabsTrigger value="insights">Insights</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
          {/* Stays alive behind the other tabs: a paired phone may be scanning. */}
          <TabsContent value="scan" forceMount className="data-[state=inactive]:hidden"><ScanReturn request={request} settings={state.settings} index={index} shelf={shelf} onLink={link} onSave={save} refused={refused} file={file} /></TabsContent>
          <TabsContent value="returns"><Returns index={index} settings={state.settings} marks={marks} onMark={mark} onSave={save} saving={queue.waiting} pieces={state.pieces} file={file} shelf={shelf} onLink={link} refresh={refresh} onHere={(awb) => { setRequest({ awb, n: Date.now() }); setTab("scan"); window.scrollTo(0, 0); }} onChanged={load} /></TabsContent>
          {/* Labels read but not saved yet survive a look at another tab. */}
          <TabsContent value="labels" forceMount={unsaved || undefined} className="data-[state=inactive]:hidden"><Labels stock={<StockUpdate pieces={state.pieces} file={file} shelf={shelf} onLink={link} refresh={refresh} onChanged={load} settings={state.settings} saving={queue.waiting} />} index={index} onPending={setUnsaved} shelf={shelf} onLink={link} onSaved={() => { load(); void index.refresh().catch(() => {}); }} /></TabsContent>
          <TabsContent value="pieces"><Pieces pieces={state.pieces} totals={state.totals} onChanged={load} /></TabsContent>
          <TabsContent value="shelf"><ShelfStock shelf={shelf} file={file} pieces={state.pieces} onSheet={() => { setTab("sheet"); window.scrollTo(0, 0); }} /></TabsContent>
          <TabsContent value="sheet"><StockSheet settings={state.settings} pieces={state.pieces} fresh={fresh && !queue.waiting} file={file} shelf={shelf} onLink={link} linked={linked} onChanged={load} /></TabsContent>
          <TabsContent value="insights"><Insights index={index} shelf={shelf} /></TabsContent>
          <TabsContent value="settings"><SettingsCard key={JSON.stringify(state.settings)} settings={state.settings} onSaved={load} /></TabsContent>
        </Tabs>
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
