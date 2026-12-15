import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import QRCode from "qrcode";
import { CameraIcon, CheckCircle2Icon, LoaderIcon, PlusIcon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Checkbox } from "@/components/ui/checkbox.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog.tsx";
import { desk, isTouch, Photo, when } from "./common.tsx";
import { arm, signal } from "./beep.ts";
import type { Links, Ret } from "./files.ts";
import { LinkSku } from "./LinkSku.tsx";
import { Scanner } from "./Scanner.tsx";
import { useRemoteHost, type Scan } from "./remote.ts";
import type { Shelf } from "./use-design-stock.ts";
import { returnKey, type Known, type ScanIndex } from "./scan-index.ts";
import { tidyCode, type StockFile } from "./use-stock-file.ts";
import { SkuPicker } from "./SkuPicker.tsx";
import type { Failed, Job } from "./save-queue.ts";

export type OnSave = (label: string, payload: Job["payload"], count: { good: number; damaged: number }) => void;
type Prices = { clearanceOn: boolean; priceMatte: number; price3d: number };

type Line = {
  sku: string; qty: number; design: string; name: string; finish: string; brand: string; model: string; modelId?: string; image: string;
  candidates: Array<{ id: string; brand: string; model: string }>; known: boolean; ask?: boolean; listing?: { productId: string } | null;
  designEmpty?: boolean | null; clearancePrice?: number;
  condition: "good" | "damaged" | ""; clearance: boolean; meesho: boolean; price: string;
};
type Parcel = { awb: string; orderNos: string[]; returnedAt: number | null; how?: string; ret?: Ret | null };
const GONE: Record<string, string> = { sent: "sent again for another order", thrown: "thrown away" };
/** Several phones fit and nobody has said which: Clearance would show the wrong one. */
const needsPhone = (l: Line) => l.condition === "good" && l.candidates.length > 0;
const aboutReturn = (r?: Ret | null) => (r?.type === "customer" ? `Customer return${r.reason ? `: ${r.reason}` : ""}. Check it well.` : r?.type === "rto" ? "RTO: the customer never opened it." : "");
const canClear = (l: Line) => l.known && !!l.listing && !!l.brand && !!l.model;
const skuOf = (l: Line) => (l.qty > 1 ? `${l.sku} × ${l.qty}` : l.sku);
const nameOf = (l?: Line) => (l ? [l.name, [l.brand, l.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") : "");

export function ScanReturn({ request, settings, index, shelf, onLink, onSave, refused, file }: { file: StockFile; refused: Failed | null; request: { awb: string; n: number } | null; settings: Prices; index: ScanIndex; shelf: Shelf; onLink: (l: Links) => Promise<void>; onSave: OnSave }) {
  const { clearanceOn } = settings;
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [parcel, setParcel] = useState<Parcel | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState("");
  const [byHand, setByHand] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ skus: string[]; good: number; damaged: number; clearance: number } | null>(null);
  // Input takes no ref, so the form does: a USB scanner types into whatever has the focus.
  const form = useRef<HTMLFormElement>(null);
  const remoteCode = useRef("");
  // What the phone's messages act on: its listener outlives any one render.
  const now = useRef({ busy, parcel, lines });
  now.current = { busy, parcel, lines };
  const working = useRef(false);
  const lock = (b: boolean) => { working.current = b; setBusy(b); };

  const toLine = useCallback((l: any): Line => {
    const base = { ...l, qty: Number(l.qty) || 1, condition: "" as const, meesho: true, price: String(l.clearancePrice || ""), clearance: false };
    return { ...base, clearance: clearanceOn && canClear(base) };
  }, [clearanceOn]);
  const clear = () => { setParcel(null); setLines([]); setMissing(""); setByHand(false); setCode(""); setError(""); };
  const focus = () => { if (!isTouch()) setTimeout(() => form.current?.querySelector("input")?.focus(), 50); };
  const cancel = () => { clear(); focus(); };
  const bad = (text: string) => { signal("bad"); setError(text); };

  /** A parcel as the page already knows it: priced and checked against the live shelf here, no server. */
  const fromIndex = (p: Known): Line[] | null => (p.look ? p.lines.map((l, n) => {
    const k = p.look![n];
    const shelved = shelf.byKey.get(tidyCode(k.design) || k.design);
    return toLine({ ...k, qty: l.qty, listing: k.listed ? { productId: "" } : null, designEmpty: shelved ? !shelved.has : null, clearancePrice: k.finish === "3D" ? settings.price3d : settings.priceMatte });
  }) : null);

  const show = (c: string, fromPhone: boolean, p: Parcel, ls: Line[]) => {
    setParcel(p); setLines(ls);
    signal(p.returnedAt ? "bad" : "read");
    if (!fromPhone) return;
    host.answer({
      code: c, state: p.returnedAt ? "returned" : "found", skus: ls.map(skuOf), name: nameOf(ls[0]),
      text: p.how ? `Marked as ${GONE[p.how] || p.how}. If it is here, press Undo on the computer in Returns, then scan it.` : p.returnedAt ? `Scanned on ${when(p.returnedAt)}. Not counted again.` : [aboutReturn(p.ret), "Is it sellable?"].filter(Boolean).join(" "),
    });
  };

  const find = async (raw: string, fromPhone = false) => {
    const c = raw.trim();
    if (!c || working.current) return;
    remoteCode.current = fromPhone ? c : "";
    clear(); setSaved(null); setCode(c);
    const hit = index.find(c);
    const ready = hit && !hit.done ? fromIndex(hit.parcel) : null;
    if (hit && ready) { show(c, fromPhone, { awb: hit.parcel.awb, orderNos: hit.parcel.orderNos, returnedAt: null, ret: hit.parcel.ret }, ready); return; }
    // Saved a moment ago on this very page: no need to ask.
    if (hit?.done && Date.now() - hit.done.at < 10 * 60_000) {
      show(c, fromPhone, { awb: hit.parcel.awb, orderNos: hit.parcel.orderNos, returnedAt: hit.done.at, how: hit.done.how, ret: hit.parcel.ret }, fromIndex(hit.parcel) || []);
      return;
    }
    signal("tick");
    lock(true);
    try {
      const r = await desk("lookup", { code: c });
      if (!r.found) {
        signal("bad"); setMissing(r.code);
        if (fromPhone) host.answer({ code: c, state: "missing", skus: [], name: "", text: "On the computer, choose what is in it. Or scan the barcode again." });
        return;
      }
      if (!r.returned) index.mark(returnKey(r.code, r.orderNos), null); // undone on another device
      show(c, fromPhone, { awb: r.code, orderNos: r.orderNos, returnedAt: r.returned?.at || null, how: r.returned?.how, ret: r.ret }, r.lines.map(toLine));
    } catch (e: any) {
      bad(e?.message || "Could not look it up. Scan it again.");
      if (fromPhone) host.answer({ code: c, state: "error", skus: [], name: "", text: e?.message || "Could not look it up. Scan it again." });
    } finally { lock(false); }
  };

  // "Open" in the returns list: an opened return has no label left to scan.
  useEffect(() => { if (request) { setCamera(false); void find(request.awb); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [request]);

  /** Done for the person scanning; the server gets it behind them (save-queue.ts). */
  const save = (p: Parcel | null, ls: Line[]) => {
    if (!p || p.returnedAt) return;
    const tell = (state: "saved" | "error", text: string) => { if (remoteCode.current) host.answer({ code: remoteCode.current, state, skus: ls.map(skuOf), name: nameOf(ls[0]), text }); };
    if (ls.some((l) => !l.condition)) { toast.error("Choose Sellable or Damaged for every item"); return; }
    const stop = ls.some((l) => l.ask) ? "Say what this SKU is first" : ls.some((l) => needsPhone(l)) ? "Choose which phone it is for first" : ls.some((l) => l.condition === "good" && !l.meesho && !l.clearance) ? "Choose Meesho, Clearance or both" : ls.some((l) => l.condition === "good" && l.clearance && !(Number(l.price) > 0)) ? "Set a Clearance price" : "";
    if (stop) { signal("bad"); toast.error(stop); tell("error", `${stop}, on the computer.`); return; }
    const count = (f: (l: Line) => boolean) => ls.filter(f).reduce((n, l) => n + l.qty, 0);
    const good = count((l) => l.condition === "good"), damaged = count((l) => l.condition === "damaged"), clearance = count((l) => l.condition === "good" && l.clearance);
    if (p.awb || p.orderNos.length) index.mark(returnKey(p.awb, p.orderNos), { at: Date.now(), how: "" });
    onSave(ls.map(skuOf).join(", "), {
      awb: p.awb, orderNos: p.orderNos,
      lines: ls.map((l) => ({ sku: l.sku, qty: l.qty, modelId: l.modelId, condition: l.condition, meesho: l.meesho, clearance: l.clearance, price: Number(l.price) })),
    }, { good, damaged });
    signal("saved");
    tell("saved", [good ? `${good} sellable` : "", damaged ? `${damaged} damaged` : "", clearance ? `${clearance} on Clearance` : ""].filter(Boolean).join(", "));
    clear();
    setSaved({ skus: ls.map(skuOf), good, damaged, clearance });
    focus();
  };

  const host = useRemoteHost((s: Scan) => {
    if (s.act === "find") {
      if (working.current) { host.answer({ code: s.code, state: "error", skus: [], name: "", text: "The computer is busy. Scan it again." }); return; }
      void find(s.code, true);
      return;
    }
    const { parcel: p, lines: ls } = now.current;
    if (!p || p.returnedAt || remoteCode.current !== s.code) { host.answer({ code: s.code, state: "error", skus: [], name: "", text: "That parcel is no longer on the computer. Scan it again." }); return; }
    const done = ls.map((l) => ({ ...l, condition: s.act as "good" | "damaged" }));
    setLines(done);
    save(p, done);
  });

  // The phone has moved on by the time the server refuses a parcel: tell it anyway.
  useEffect(() => {
    if (refused) host.answer({ code: refused.payload.awb, state: "error", skus: [refused.label], name: "", text: `${refused.error}. See the computer.`, late: true });
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [refused]);

  const patch = (i: number, p: Partial<Line>) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...p } : l)));
  // One item: the tap saves it. Several: each is chosen, then saved together.
  const choose = (i: number, condition: "good" | "damaged") => {
    const next = lines.map((l, n) => (n === i ? { ...l, condition } : l));
    setLines(next);
    if (next.length === 1) save(parcel, next);
  };
  const again = async (i: number, modelId?: string) => {
    const l = lines[i];
    lock(true);
    try { patch(i, { ...toLine({ ...(await desk("describe", { sku: l.sku, modelId })), qty: l.qty }), condition: l.condition, meesho: l.meesho }); }
    catch (e: any) { bad(e?.message || "Something went wrong"); } finally { lock(false); }
  };
  /** A piece named by its listing: a parcel whose label isn't here, or (no AWB) one that never got a label. */
  const addBySku = async (sku: string, awb: string) => {
    if (working.current) return;
    lock(true); setError("");
    try {
      const l = toLine({ qty: 1, ...(await desk("describe", { sku })) });
      setParcel({ awb, orderNos: [], returnedAt: null }); setLines([l]); setMissing(""); setByHand(false); setSaved(null);
    } catch (e: any) { bad(e?.message || "Something went wrong"); } finally { lock(false); }
  };

  // Pairing
  const [pairing, setPairing] = useState(false);
  const [qr, setQr] = useState("");
  const pair = async () => {
    arm();
    try {
      const id = await host.start();
      setQr(await QRCode.toDataURL(`${location.origin}/backend-skinly/scanner#${id}`, { width: 560, margin: 1 }));
      setPairing(true);
    } catch (e: any) { toast.error(e?.message || "Could not connect a phone"); }
  };
  useEffect(() => { if (host.connected) setPairing(false); }, [host.connected]);

  const open = parcel && !parcel.returnedAt;
  const ready = open && lines.length > 0 && lines.every((l) => l.condition && !l.ask);
  const one = lines.length === 1;
  return (
    <Card className="max-sm:border-0 max-sm:shadow-none">
      <CardHeader className="max-sm:px-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Scan a returned parcel</CardTitle>
          {host.connected ? (
            <span className="flex items-center gap-2 text-sm font-semibold text-[#1b7462]"><SmartphoneIcon className="size-4" /> Phone connected <Button size="sm" variant="ghost" onClick={host.stop}>Disconnect</Button></span>
          ) : <Button variant="outline" className="hidden h-11 md:inline-flex" onClick={() => void pair()}><SmartphoneIcon className="mr-2 size-4" /> Use a phone as scanner</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-4 max-sm:px-0">
        <Dialog open={pairing} onOpenChange={setPairing}>
          <DialogContent className="max-w-sm">
            <DialogHeader><DialogTitle>Scan this with the phone's camera</DialogTitle>
              <DialogDescription>Then press Start scanning on the phone. Keep this page open here. The phone needs internet, not the same Wi-Fi, and no login. The code works for 12 hours; don't share it.</DialogDescription></DialogHeader>
            {qr && <img src={qr} alt="QR code that connects the phone" className="mx-auto size-64" />}
          </DialogContent>
        </Dialog>

        {saved && (
          <div role="status" className="rounded-xl bg-[#1b7462] p-4 text-white">
            <p className="flex items-center gap-2 text-xl font-bold"><CheckCircle2Icon className="size-7 shrink-0" /> Added to returns. Scan the next one.</p>
            {saved.skus.map((x, i) => <p key={i} className="mt-1 break-all font-mono text-2xl font-bold leading-tight">{x}</p>)}
            <p className="mt-2 text-sm">{[saved.good ? `${saved.good} sellable` : "", saved.damaged ? `${saved.damaged} damaged` : "", saved.clearance ? `${saved.clearance} on Clearance` : ""].filter(Boolean).join(" · ")}</p>
          </div>
        )}
        {open && lines.length > 0 && (
          <div role="status" className="rounded-xl border-4 border-[#1b7462] bg-[#1b7462]/10 p-4">
            <p className="flex items-center gap-2 font-bold"><CheckCircle2Icon className="size-5 shrink-0 text-[#1b7462]" /> {parcel.awb ? <>Scanned <span className="break-all font-mono text-sm">{parcel.awb}</span></> : "Piece with no label"}</p>
            {lines.map((l, i) => <p key={i} className="mt-1 break-all font-mono text-2xl font-bold leading-tight">{skuOf(l)}</p>)}
            {aboutReturn(parcel.ret) && <p className={`mt-2 text-sm font-semibold ${parcel.ret?.type === "customer" ? "text-red-700" : ""}`}>{aboutReturn(parcel.ret)}</p>}
          </div>
        )}
        {(error || missing || parcel?.returnedAt) && (
          <div role="alert" className="space-y-3 rounded-xl bg-red-600 p-4 text-white">
            <p className="flex items-center gap-2 text-xl font-bold"><TriangleAlertIcon className="size-7 shrink-0" /> {error ? "Not done" : missing ? "Not in the labels" : parcel?.how ? `Marked as ${GONE[parcel.how] || parcel.how}` : "Already scanned"}</p>
            <p className="break-words">{error || (missing ? `${missing} is not in the uploaded labels. Choose what is in it below (its label has the SKU), or scan the barcode again.` : parcel!.how ? `This parcel is marked as ${GONE[parcel!.how] || parcel!.how}. If it is still here, press Undo next to it in Returns (done), then scan it.` : `This parcel was scanned on ${when(parcel!.returnedAt!)}. It is not counted again.`)}</p>
            {missing && (
              <SkuPicker file={file} shelf={shelf} busy={busy} onPick={(x) => void addBySku(x, missing)} />
            )}
            {!open && <Button variant="outline" className="h-12 w-full bg-white text-base font-semibold text-red-700" onClick={cancel}>Scan again</Button>}
          </div>
        )}

        {!parcel && !missing && (camera ? (
          <div className="space-y-2">
            <Scanner active={!busy && !error} onCode={(c) => void find(c)} />
            <Button variant="outline" className="h-12 w-full" onClick={() => setCamera(false)}>Close camera</Button>
          </div>
        ) : (
          <>
            <Button type="button" className="h-20 w-full text-xl font-bold md:hidden" onClick={() => { arm(); setCamera(true); }}><CameraIcon className="mr-3 size-7" /> Scan with the camera</Button>
            <form ref={form} className="flex gap-2" onSubmit={(e) => { e.preventDefault(); arm(); void find(code); }}>
              <Input autoFocus={!isTouch()} value={code} onChange={(e) => setCode(e.target.value)} placeholder="AWB or order number" autoCapitalize="characters" autoCorrect="off" spellCheck={false} className="h-12 font-mono" aria-label="AWB or order number" />
              <Button type="submit" className="h-12" disabled={busy || !code.trim()}>{busy ? <LoaderIcon className="size-4 animate-spin" /> : "Find"}</Button>
              <Button type="button" variant="outline" className="hidden h-12 md:inline-flex" onClick={() => { arm(); setCamera(true); }} aria-label="Scan with this device's camera"><CameraIcon className="size-5" /></Button>
            </form>
            {byHand ? (
              <div className="space-y-3 rounded-xl border-2 p-4">
                <div><p className="font-bold">Add a piece with no label</p><p className="text-sm text-muted-foreground">For one you cut, but the order was cancelled before its label came. Choose its design and phone, then Sellable.</p></div>
                <SkuPicker file={file} shelf={shelf} busy={busy} onPick={(x) => void addBySku(x, "")} />
                <Button type="button" variant="ghost" className="h-11" onClick={() => setByHand(false)}>Cancel</Button>
              </div>
            ) : <Button type="button" variant="outline" className="h-12 w-full" onClick={() => { arm(); remoteCode.current = ""; setByHand(true); }}><PlusIcon className="mr-2 size-4" /> Add a piece with no label</Button>}
          </>
        ))}

        {open && lines.map((l, i) => (
          <div key={i} className="space-y-3 rounded-xl border-2 p-3 sm:p-4">
            {l.ask && <LinkSku unknown={{ title: "", skus: [{ sku: l.sku, device: "" }] }} shelf={shelf} onLink={async (x) => { await onLink(x); await again(i); }} />}
            {(l.name || l.image) && (
              <div className="flex gap-4">
                <Photo src={l.image} className="size-28 sm:size-36" />
                <div className="min-w-0 space-y-1">
                  <p className="text-lg font-bold leading-tight">{l.name || l.sku}</p>
                  {l.model && <p className="font-semibold">{l.brand} {l.model}</p>}
                  {l.finish && <p className="text-sm text-muted-foreground">{l.design} · {l.finish} · Qty {l.qty}</p>}
                </div>
              </div>
            )}
            {l.candidates.length > 0 && (
              <label className="block text-sm font-medium">This SKU fits more than one phone. Which one is it?
                <select className="mt-1 block h-12 w-full rounded-md border bg-background px-2 text-base" value="" onChange={(e) => { if (e.target.value) void again(i, e.target.value); }}>
                  <option value="">Choose</option>
                  {l.candidates.map((m) => <option key={m.id} value={m.id}>{m.brand} {m.model}</option>)}
                </select>
              </label>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={l.condition === "good" ? "default" : "outline"} className="h-16 text-lg font-bold" onClick={() => choose(i, "good")}>Sellable</Button>
              <Button type="button" variant={l.condition === "damaged" ? "destructive" : "outline"} className="h-16 text-lg font-bold" onClick={() => choose(i, "damaged")}>Damaged</Button>
            </div>
            {l.condition !== "damaged" && (
              <div className="text-sm">
                <label className="flex min-h-11 items-center gap-3"><Checkbox className="size-5" checked={l.meesho} onCheckedChange={(v) => patch(i, { meesho: v === true })} /> Add to the Meesho stock sheet</label>
                <div className="flex min-h-11 flex-wrap items-center gap-2">
                  <label className="flex items-center gap-3"><Checkbox className="size-5" checked={l.clearance} disabled={!canClear(l)} onCheckedChange={(v) => patch(i, { clearance: v === true })} /> Put on Clearance at ₹</label>
                  <Input value={l.price} onChange={(e) => patch(i, { price: e.target.value.replace(/\D/g, "") })} disabled={!l.clearance} inputMode="numeric" className="h-10 w-20" aria-label="Clearance price" />
                </div>
                {!canClear(l) && !l.ask && <p className="text-muted-foreground">{!l.known ? "Not a phone skin of ours, so it can't go on Clearance from here." : !l.model ? "Clearance needs the phone model." : "This design has no phone skin listing on the website."}</p>}
                {l.designEmpty && l.meesho && l.clearance && (
                  <p className="mt-1 rounded-lg bg-amber-50 p-2 text-amber-900">{l.design} is finished. If this piece sells in both places, one order has to be cancelled. Untick one to be safe.</p>
                )}
              </div>
            )}
          </div>
        ))}

        {open && (
          // Within the thumb's reach on a phone, however long the parcel's list is.
          <div className="flex gap-2 max-sm:sticky max-sm:bottom-0 max-sm:-mx-4 max-sm:border-t max-sm:bg-background max-sm:p-4">
            {!one && <Button className="h-14 flex-1 text-lg font-bold" disabled={busy || !ready} onClick={() => save(parcel, lines)}>Save return</Button>}
            <Button variant="outline" className={one ? "h-12 flex-1" : "h-14"} disabled={busy} onClick={cancel}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
