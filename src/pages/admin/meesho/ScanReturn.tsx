import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import QRCode from "qrcode";
import { CameraIcon, CheckCircle2Icon, LoaderIcon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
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

type Line = {
  sku: string; qty: number; design: string; name: string; finish: string; brand: string; model: string; modelId?: string; image: string;
  candidates: Array<{ id: string; brand: string; model: string }>; known: boolean; ask?: boolean; listing?: { productId: string } | null;
  designEmpty?: boolean | null; clearancePrice?: number;
  condition: "good" | "damaged" | ""; clearance: boolean; meesho: boolean; price: string;
};
type Parcel = { awb: string; orderNos: string[]; returnedAt: number | null; sentAgain?: boolean; ret?: Ret | null };
const aboutReturn = (r?: Ret | null) => (r?.type === "customer" ? `Customer return${r.reason ? `: ${r.reason}` : ""}. Check it well.` : r?.type === "rto" ? "RTO: the customer never opened it." : "");
const canClear = (l: Line) => l.known && !!l.listing && !!l.brand && !!l.model;
const skuOf = (l: Line) => (l.qty > 1 ? `${l.sku} × ${l.qty}` : l.sku);
const nameOf = (l?: Line) => (l ? [l.name, [l.brand, l.model].filter(Boolean).join(" ")].filter(Boolean).join(" · ") : "");

export function ScanReturn({ clearanceOn, shelf, onLink, onSaved }: { clearanceOn: boolean; shelf: Shelf; onLink: (l: Links) => Promise<void>; onSaved: () => void }) {
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [parcel, setParcel] = useState<Parcel | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [missing, setMissing] = useState("");
  const [sku, setSku] = useState("");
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
  const clear = () => { setParcel(null); setLines([]); setMissing(""); setSku(""); setCode(""); setError(""); };
  const focus = () => { if (!isTouch()) setTimeout(() => form.current?.querySelector("input")?.focus(), 50); };
  const cancel = () => { clear(); focus(); };
  const bad = (text: string) => { signal("bad"); setError(text); };

  const find = async (raw: string, fromPhone = false) => {
    const c = raw.trim();
    if (!c || working.current) return;
    remoteCode.current = fromPhone ? c : "";
    clear(); setSaved(null); setCode(c); lock(true);
    try {
      const r = await desk("lookup", { code: c });
      if (!r.found) {
        signal("bad"); setMissing(r.code);
        if (fromPhone) host.answer({ code: c, state: "missing", skus: [], name: "", text: "Type the SKU on the computer, or scan the barcode again." });
        return;
      }
      const ls: Line[] = r.lines.map(toLine);
      setParcel({ awb: r.code, orderNos: r.orderNos, returnedAt: r.returned?.at || null, sentAgain: r.returned?.sentAgain, ret: r.ret });
      setLines(ls);
      signal(r.returned ? "bad" : "read");
      if (fromPhone) host.answer({ code: c, state: r.returned ? "returned" : "found", skus: ls.map(skuOf), name: nameOf(ls[0]), text: r.returned?.sentAgain ? "Marked as sent again. If it is here, press Undo on the computer in Returns, then scan it." : r.returned ? `Scanned on ${when(r.returned.at)}. Not counted again.` : [aboutReturn(r.ret), "Is it sellable?"].filter(Boolean).join(" ") });
    } catch (e: any) {
      bad(e?.message || "Could not look it up. Scan it again.");
      if (fromPhone) host.answer({ code: c, state: "error", skus: [], name: "", text: e?.message || "Could not look it up. Scan it again." });
    } finally { lock(false); }
  };

  const save = async (p: Parcel | null, ls: Line[]) => {
    if (!p || working.current) return;
    const tell = (state: "saved" | "error", text: string) => { if (remoteCode.current) host.answer({ code: remoteCode.current, state, skus: ls.map(skuOf), name: nameOf(ls[0]), text }); };
    if (ls.some((l) => !l.condition)) { toast.error("Choose Sellable or Damaged for every item"); return; }
    if (ls.some((l) => l.ask)) { bad("Say what the SKU is first"); tell("error", "Say on the computer what this SKU is, then save there."); return; }
    lock(true); setError("");
    try {
      const r = await desk("saveReturn", {
        awb: p.awb, orderNos: p.orderNos,
        lines: ls.map((l) => ({ sku: l.sku, qty: l.qty, modelId: l.modelId, condition: l.condition, meesho: l.meesho, clearance: l.clearance, price: Number(l.price) })),
      });
      signal("saved");
      tell("saved", [r.good ? `${r.good} sellable` : "", r.damaged ? `${r.damaged} damaged` : "", r.clearance ? `${r.clearance} on Clearance` : ""].filter(Boolean).join(", "));
      clear();
      setSaved({ skus: ls.map(skuOf), good: r.good, damaged: r.damaged, clearance: r.clearance });
      focus();
      onSaved();
    } catch (e: any) { bad(e?.message || "Not saved. Try again."); tell("error", e?.message || "Not saved. Try again."); } finally { lock(false); }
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
    void save(p, done);
  });

  const patch = (i: number, p: Partial<Line>) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...p } : l)));
  const again = async (i: number, modelId?: string) => {
    const l = lines[i];
    lock(true);
    try { patch(i, { ...toLine({ ...(await desk("describe", { sku: l.sku, modelId })), qty: l.qty }), condition: l.condition, meesho: l.meesho }); }
    catch (e: any) { bad(e?.message || "Something went wrong"); } finally { lock(false); }
  };
  const addBySku = async () => {
    if (!sku.trim() || working.current) return;
    lock(true); setError("");
    try {
      const l = toLine({ qty: 1, ...(await desk("describe", { sku })) });
      setParcel({ awb: missing, orderNos: [], returnedAt: null }); setLines([l]); setMissing("");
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
            <p className="flex items-center gap-2 font-bold"><CheckCircle2Icon className="size-5 shrink-0 text-[#1b7462]" /> Scanned <span className="break-all font-mono text-sm">{parcel.awb}</span></p>
            {lines.map((l, i) => <p key={i} className="mt-1 break-all font-mono text-2xl font-bold leading-tight">{skuOf(l)}</p>)}
            {aboutReturn(parcel.ret) && <p className={`mt-2 text-sm font-semibold ${parcel.ret?.type === "customer" ? "text-red-700" : ""}`}>{aboutReturn(parcel.ret)}</p>}
          </div>
        )}
        {(error || missing || parcel?.returnedAt) && (
          <div role="alert" className="space-y-3 rounded-xl bg-red-600 p-4 text-white">
            <p className="flex items-center gap-2 text-xl font-bold"><TriangleAlertIcon className="size-7 shrink-0" /> {error ? "Not done" : missing ? "Not in the labels" : parcel?.sentAgain ? "Marked as sent again" : "Already scanned"}</p>
            <p className="break-words">{error || (missing ? `${missing} is not in the uploaded labels. Scan the AWB barcode again, or type the SKU printed under Product Details.` : parcel!.sentAgain ? "This parcel is marked as sent again for another order. If it is still here, press Undo next to it in Returns (scanned or sent), then scan it." : `This parcel was scanned on ${when(parcel!.returnedAt!)}. It is not counted again.`)}</p>
            {missing && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void addBySku(); }}>
                <Input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="GS5-M-76-Motorola-Edge-50-Fusion" autoCapitalize="characters" autoCorrect="off" spellCheck={false} className="h-12 bg-white font-mono text-black" aria-label="SKU on the label" />
                <Button type="submit" variant="outline" className="h-12 bg-white text-black" disabled={busy || !sku.trim()}>Use SKU</Button>
              </form>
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
              <Button type="button" variant={l.condition === "good" ? "default" : "outline"} className="h-16 text-lg font-bold" onClick={() => patch(i, { condition: "good" })}>Sellable</Button>
              <Button type="button" variant={l.condition === "damaged" ? "destructive" : "outline"} className="h-16 text-lg font-bold" onClick={() => patch(i, { condition: "damaged" })}>Damaged</Button>
            </div>
            {l.condition === "good" && (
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
            <Button className="h-14 flex-1 text-lg font-bold" disabled={busy || !ready} onClick={() => void save(parcel, lines)}>{busy ? "Saving…" : "Save return"}</Button>
            <Button variant="outline" className="h-14" disabled={busy} onClick={cancel}>Cancel</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
