import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useQuery, useMutation, useAction } from "@/lib/firebase-hooks";
import { api } from "@/lib/firebase-api";
import { Card, CardContent } from "@/components/ui/card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog.tsx";
import { rotateImageDataUrl } from "@/lib/image-processing.ts";
import {
  ScissorsIcon, SearchIcon, ImageIcon, UploadIcon, PlusIcon, TrashIcon,
  Loader2Icon, AlertTriangleIcon, RotateCwIcon, RotateCcwIcon, PencilIcon, WrenchIcon,
} from "lucide-react";
import { LaptopSkuFix } from "./laptop-sku-fix.tsx";
import { PrecutImport } from "./precut-import.tsx";

/** Gadgets a design's sheets or pieces can be cut for. */
const GADGET_CHOICES = ["phone", "laptop", "tablet", "console", "controller", "camera", "lens", "charger", "drone", "mac-mini", "gimbals", "action-camera", "pocket-camera"];

/**
 * Stock for designs that come as printed sheets rather than off a roll.
 *
 * The number that matters is one per design, not one per product: a cutout's
 * sheets are shared by every product printed from it, and a variant spends
 * `materialMultiplier` of them — one for a laptop lid, two for lid plus
 * keyboard. So the table shows what a given sheet count actually yields in each
 * view rather than leaving that arithmetic to the reader.
 *
 * A design is often sold under two SKU codes, one per view, and those are
 * aliases of one record. Splitting them would split the pile and let both be
 * sold at once.
 */

export function CutoutsManagement() {
  const cutouts = useQuery(api.aiMockups.getCutouts) as any[] | undefined;
  const variantIndex = useQuery(api.rollsManagement.getProductsByRNumber) as
    { groups?: Record<string, any[]>; unmapped?: any[] } | undefined;
  const createCutout = useMutation(api.aiMockups.createCutoutInventory);
  const updateCutout = useMutation(api.aiMockups.updateCutoutInventory);
  const deleteCutout = useMutation(api.aiMockups.deleteCutoutInventory);
  const uploadToLibrary = useAction(api.mediaLibrary.uploadAndAddToLibrary);
  const recalcStock = useAction(api.materials.recalcMaterialStock);

  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [staged, setStaged] = useState<{ id: string; dataUrl: string; turns: number } | null>(null);
  const [adding, setAdding] = useState(false);
  // The design whose photo is open full size.
  const [viewing, setViewing] = useState<any | null>(null);
  const [draft, setDraft] = useState({ cutoutNumber: "", designName: "", sheetsAvailable: "0", finish: "3D Textured", aliases: "" });
  // The cutout being edited, or null. Shares the form with "Add".
  const [editing, setEditing] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [fixingSkus, setFixingSkus] = useState(false);
  const [importing, setImporting] = useState(false);
  const [kindFilter, setKindFilter] = useState<"all" | "precut" | "sheet">("all");
  const [usableFor, setUsableFor] = useState<string[]>([]);
  const blankDraft = { cutoutNumber: "", designName: "", sheetsAvailable: "0", finish: "3D Textured", aliases: "" };
  const uploadFor = useRef<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  /** Views this cutout is used in, and what one sheet-pile yields in each. */
  const usage = useMemo(() => {
    const rows = [
      ...Object.values(variantIndex?.groups || {}).flat(),
      ...(variantIndex?.unmapped || []),
    ];
    const byCode: Record<string, { title: string; multiplier: number }[]> = {};
    for (const row of rows) {
      const sku = String(row.sku || "").trim();
      if (!sku) continue;
      // Index both readings: most SKUs are <design>-<view>, but the single-view
      // ones are the bare design code with nothing trailing it.
      const parts = sku.split("-");
      const entry = {
        title: String(row.variantTitle || ""),
        multiplier: Number(row.materialMultiplier) || 1,
      };
      (byCode[sku.toUpperCase()] ||= []).push(entry);
      if (parts.length >= 2) (byCode[parts.slice(0, -1).join("-").toUpperCase()] ||= []).push(entry);
    }
    return byCode;
  }, [variantIndex]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (cutouts || [])
      .filter((c) =>
        kindFilter === "all" ||
        (kindFilter === "precut" ? c.kind === "precut" : c.kind !== "precut")
      )
      .filter((c) =>
        !q ||
        String(c.cutoutNumber || "").toLowerCase().includes(q) ||
        String(c.designName || "").toLowerCase().includes(q) ||
        (c.aliases || []).some((a: string) => a.toLowerCase().includes(q))
      )
      .sort((a, b) => String(a.cutoutNumber).localeCompare(String(b.cutoutNumber), undefined, { numeric: true }));
  }, [cutouts, search, kindFilter]);

  const totals = useMemo(() => {
    const list = cutouts || [];
    return {
      designs: list.length,
      sheets: list.reduce((n, c) => n + (Number(c.sheetsAvailable) || 0), 0),
      noPhoto: list.filter((c) => !c.rawImageUrl).length,
      noStock: list.filter((c) => !(Number(c.sheetsAvailable) > 0)).length,
    };
  }, [cutouts]);

  const onPickFile = async (file: File) => {
    const id = uploadFor.current;
    if (!id) return;
    // Held, not sent. Which way up the sheet sits is what the mockup model
    // copies literally, and a phone photo of a sheet on a table lands in
    // whatever orientation the phone decided.
    const dataUrl = await new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    setStaged({ id, dataUrl, turns: 0 });
    if (fileRef.current) fileRef.current.value = "";
  };

  const commitPhoto = async () => {
    if (!staged) return;
    const { id, dataUrl, turns } = staged;
    const cutout = (cutouts || []).find((c) => c._id === id);
    setBusy(id);
    try {
      const base64 = turns ? await rotateImageDataUrl(dataUrl, turns * 90) : dataUrl;
      const stem = String(cutout?.cutoutNumber || id).toUpperCase().replace(/[^A-Z0-9-]/g, "");
      const result: any = await uploadToLibrary({
        fileBase64: base64,
        key: `design-raw/${stem}.webp`,
        filename: `${stem}.webp`,
        folder: "design-raw",
        contentType: /data:([^;,]+)/.exec(base64)?.[1] || "image/jpeg",
        tags: ["raw-design", "cutout", stem],
      });
      const url = result?.url || result?.publicUrl;
      if (!url) throw new Error(result?.error || "Upload failed");
      await updateCutout({ id, rawImageUrl: url });
      setStaged(null);
      toast.success("Design photo saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
      uploadFor.current = null;
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const openEdit = (c: any) => {
    setEditing(c);
    setDraft({
      cutoutNumber: String(c.cutoutNumber || ""),
      designName: String(c.designName || ""),
      sheetsAvailable: String(Number(c.sheetsAvailable) || 0),
      finish: String(c.finish || ""),
      aliases: (c.aliases || []).join(", "),
    });
    setUsableFor(Array.isArray(c.usableFor) ? c.usableFor : []);
  };

  const closeForm = () => {
    setAdding(false);
    setEditing(null);
    setDraft(blankDraft);
    setUsableFor([]);
  };

  const parseCodes = (v: string) =>
    [...new Set(v.split(",").map((a) => a.trim().toUpperCase()).filter(Boolean))];

  const saveForm = async () => {
    const cutoutNumber = draft.cutoutNumber.trim().toUpperCase();
    if (!cutoutNumber) return;
    const aliases = parseCodes(draft.aliases).filter((a) => a !== cutoutNumber);
    // A code may belong to one cutout only, or two piles would both claim the
    // same listings and the stock would be counted twice.
    const taken = (cutouts || []).find((c) =>
      c._id !== editing?._id &&
      [c.cutoutNumber, ...(c.aliases || [])].map((x: string) => String(x).toUpperCase())
        .some((x: string) => x === cutoutNumber || aliases.includes(x))
    );
    if (taken) {
      toast.error(`A code here already belongs to cutout ${taken.cutoutNumber}`);
      return;
    }
    const fields = {
      cutoutNumber,
      designName: draft.designName.trim(),
      sheetsAvailable: Math.max(0, parseInt(draft.sheetsAvailable) || 0),
      finish: draft.finish.trim(),
      aliases,
      // Empty means any gadget; a pre-cut phone design says ["phone"].
      usableFor,
      ...(usableFor.length === 1 && usableFor[0] === "phone" ? { kind: "precut" } : {}),
    };
    setSaving(true);
    try {
      if (editing) {
        await updateCutout({ id: editing._id, ...fields });
        // Codes that were dropped stop feeding their listings; codes that were
        // added start. Recalculate both sides.
        const before = [editing.cutoutNumber, ...(editing.aliases || [])];
        const codes = [...new Set([...before, cutoutNumber, ...aliases].map((x) => String(x).toUpperCase()))];
        try { await recalcStock({ codes }); } catch { toast.warning("Saved, but restocking the variants failed"); }
        toast.success(`Cutout ${cutoutNumber} updated`);
      } else {
        await createCutout({ ...fields, isActive: true, createdAt: Date.now() });
        try { await recalcStock({ codes: [cutoutNumber, ...aliases] }); } catch { /* nothing uses it yet */ }
        toast.success("Cutout added");
      }
      closeForm();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  if (cutouts === undefined) {
    return (
      <div className="space-y-3">
        <LoadingNote text="Loading cutouts…" />
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}
      </div>
    );
  }
  const usageLoading = variantIndex === undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-semibold">
            <ScissorsIcon className="size-5 text-sky-600" />
            Cutouts
          </h3>
          <p className="text-sm text-muted-foreground">
            Designs printed as sheets. Stock is held once per design and shared by every product made from it.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setImporting(true)}>
            <UploadIcon className="mr-1.5 size-4" />
            Import pre-cut phone designs
          </Button>
          <Button variant="outline" onClick={() => setFixingSkus(true)}>
            <WrenchIcon className="mr-1.5 size-4" />
            Fix laptop SKUs
          </Button>
          <Button onClick={() => { setDraft(blankDraft); setAdding(true); }}>
            <PlusIcon className="mr-1.5 size-4" />
            Add cutout
          </Button>
        </div>
      </div>

      {usageLoading && (
        <LoadingNote text="Working out which listings use each design — this reads the whole catalogue and can take up to 10 seconds. The list below is already editable." />
      )}

      {fixingSkus && <LaptopSkuFix cutouts={cutouts} onClose={() => setFixingSkus(false)} />}
      {importing && <PrecutImport cutouts={cutouts} onClose={() => setImporting(false)} />}

      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="Designs" value={totals.designs} />
        <Stat label="Sheets in stock" value={totals.sheets} />
        <Stat label="Without stock" value={totals.noStock} tone={totals.noStock ? "amber" : undefined} />
        <Stat label="Without a photo" value={totals.noPhoto} tone={totals.noPhoto ? "amber" : undefined} />
      </div>

      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code, alias or design name" className="pl-9" />
      </div>
      <div className="flex flex-wrap gap-1.5">
        {([["all", "All"], ["precut", "Phone pre-cut (L, M, T, A…)"], ["sheet", "Sheets (laptop and others)"]] as const).map(([k, label]) => (
          <Button key={k} size="sm" variant={kindFilter === k ? "default" : "outline"} className="h-7 text-xs" onClick={() => setKindFilter(k)}>
            {label} ({(cutouts || []).filter((c) => k === "all" || (k === "precut" ? c.kind === "precut" : c.kind !== "precut")).length})
          </Button>
        ))}
      </div>

      <input ref={fileRef} type="file" accept="image/*" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void onPickFile(f); }} />

      {staged && (
        <Dialog open onOpenChange={(o) => { if (!o && !busy) setStaged(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Which way up is this design?</DialogTitle>
            </DialogHeader>
            <div className="flex justify-center rounded-lg border bg-muted/30 p-3">
              <img
                src={staged.dataUrl}
                alt="Design photo"
                className="max-h-64 object-contain"
                style={{ transform: `rotate(${staged.turns * 90}deg)` }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              The mockup studio copies this orientation exactly, so turn it until the design reads
              the right way up.
            </p>
            <DialogFooter className="sm:justify-between">
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setStaged({ ...staged, turns: staged.turns - 1 })}>
                  <RotateCcwIcon className="mr-1.5 size-3.5" />
                  Left
                </Button>
                <Button variant="outline" size="sm" onClick={() => setStaged({ ...staged, turns: staged.turns + 1 })}>
                  <RotateCwIcon className="mr-1.5 size-3.5" />
                  Right
                </Button>
              </div>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setStaged(null)}>Cancel</Button>
                <Button size="sm" disabled={!!busy} onClick={() => void commitPhoto()}>
                  {busy ? <Loader2Icon className="mr-1.5 size-3.5 animate-spin" /> : <UploadIcon className="mr-1.5 size-3.5" />}
                  Save photo
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <div className="space-y-2">
        {rows.map((c) => {
          const codes = [c.cutoutNumber, ...(c.aliases || [])];
          const uses = codes.flatMap((code: string) => usage[String(code).toUpperCase()] || []);
          const byView = new Map<string, number>();
          uses.forEach((u) => { if (u.title) byView.set(u.title, u.multiplier); });
          const sheets = Number(c.sheetsAvailable) || 0;
          return (
            <Card key={c._id}>
              <CardContent className="flex flex-wrap items-center gap-3 p-3">
                <button
                  type="button"
                  onClick={() => { if (c.rawImageUrl) setViewing(c); else { uploadFor.current = c._id; fileRef.current?.click(); } }}
                  className="group relative size-14 shrink-0 overflow-hidden rounded-lg border bg-muted"
                  title={c.rawImageUrl ? "See the photo full size" : "Upload design photo"}
                  aria-label={`${c.rawImageUrl ? "See" : "Upload"} the photo of ${c.cutoutNumber}`}
                >
                  {busy === c._id ? (
                    <div className="flex size-full items-center justify-center"><Loader2Icon className="size-4 animate-spin" /></div>
                  ) : c.rawImageUrl ? (
                    <>
                      <img src={c.rawImageUrl} alt="" className="size-full object-cover" />
                      <span className="absolute inset-0 hidden items-center justify-center bg-black/50 group-hover:flex">
                        <SearchIcon className="size-4 text-white" />
                      </span>
                    </>
                  ) : (
                    <div className="flex size-full flex-col items-center justify-center gap-0.5 text-muted-foreground/60">
                      <ImageIcon className="size-4" />
                      <span className="text-[9px]">add</span>
                    </div>
                  )}
                </button>

                <div className="min-w-[11rem] flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-sm font-semibold">{c.cutoutNumber}</span>
                    {(c.aliases || []).map((a: string) => (
                      <span key={a} className="rounded bg-muted px-1 font-mono text-[10px] text-muted-foreground">{a}</span>
                    ))}
                    {c.finish && <Badge variant="outline" className="text-[10px]">{c.finish}</Badge>}
                    {Array.isArray(c.usableFor) && c.usableFor.length > 0 && (
                      <Badge className="bg-sky-600 text-[10px]">{c.usableFor.join(", ")} only</Badge>
                    )}
                  </div>
                  <p className="truncate text-sm text-muted-foreground">{c.designName || "Untitled"}</p>
                </div>

                <div className="flex items-center gap-1.5">
                  <Label className="text-xs text-muted-foreground">Sheets</Label>
                  <Input
                    type="number" min="0" step="1"
                    className="h-8 w-20 text-sm"
                    defaultValue={sheets}
                    onBlur={async (e) => {
                      const next = Math.max(0, parseInt(e.target.value) || 0);
                      if (next === sheets) return;
                      await updateCutout({ id: c._id, sheetsAvailable: next });
                      // Sheets are the shelf; inventoryQuantity is what the
                      // storefront gates on. Push the new figure through or the
                      // change stops at this table.
                      try {
                        const r: any = await recalcStock({ codes });
                        // Report what the sheet count now feeds, not how many rows happened to
                        // change: "0 variants restocked" reads as a failure when the real
                        // answer is that the listings already agreed with the shelf.
                        const fed = r?.matched ?? r?.updated ?? 0;
                        toast.success(
                          fed
                            ? `${c.cutoutNumber}: ${next} sheet${next === 1 ? "" : "s"} · ${fed} variant${fed === 1 ? "" : "s"} now stocked from it`
                            : `${c.cutoutNumber}: ${next} sheet${next === 1 ? "" : "s"} · no listing uses this design yet`
                        );
                      } catch {
                        toast.warning(`${c.cutoutNumber}: ${next} sheets saved, but restocking the variants failed`);
                      }
                    }}
                  />
                </div>

                {/* The whole point: what that pile actually makes. */}
                <div className="flex min-w-[12rem] flex-wrap gap-1.5">
                  {usageLoading ? (
                    <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Loader2Icon className="size-3 animate-spin" /> checking listings…
                    </span>
                  ) : byView.size === 0 ? (
                    <span className="flex items-center gap-1 text-[11px] text-amber-600">
                      <AlertTriangleIcon className="size-3" /> no product uses this code yet
                    </span>
                  ) : (
                    [...byView.entries()].map(([view, mult]) => (
                      <Badge key={view} variant="outline" className="gap-1 text-[10px] tabular-nums">
                        {view}
                        <span className="font-semibold">{Math.floor(sheets / Math.max(mult, 1))}</span>
                      </Badge>
                    ))
                  )}
                </div>

                <Button size="sm" variant="ghost" className="shrink-0" title="Edit cutout" onClick={() => openEdit(c)}>
                  <PencilIcon className="size-3.5" />
                </Button>
                <Button
                  size="sm" variant="ghost" className="shrink-0 text-rose-600"
                  onClick={async () => {
                    if (!confirm(`Delete cutout ${c.cutoutNumber}? Products using it will stop tracking stock.`)) return;
                    await deleteCutout({ id: c._id });
                    toast.success("Cutout deleted");
                  }}
                >
                  <TrashIcon className="size-3.5" />
                </Button>
              </CardContent>
            </Card>
          );
        })}
        {!rows.length && (
          <Card><CardContent className="py-10 text-center text-muted-foreground">
            {search ? "Nothing matches that search." : "No cutouts yet."}
          </CardContent></Card>
        )}
      </div>

      <Dialog open={!!viewing} onOpenChange={(o) => { if (!o) setViewing(null); }}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{viewing?.cutoutNumber} <span className="font-normal text-muted-foreground">{viewing?.designName}</span></DialogTitle>
          </DialogHeader>
          {viewing && <img src={viewing.rawImageUrl} alt={viewing.designName || viewing.cutoutNumber} className="mx-auto max-h-[70vh] max-w-full rounded-lg object-contain" />}
          <DialogFooter>
            <Button variant="outline" asChild><a href={viewing?.rawImageUrl} target="_blank" rel="noreferrer">Open in a new tab</a></Button>
            <Button onClick={() => { uploadFor.current = viewing._id; setViewing(null); fileRef.current?.click(); }}>
              <UploadIcon className="mr-1.5 size-4" /> Replace photo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={adding || !!editing} onOpenChange={(o) => { if (!o && !saving) closeForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? `Edit cutout ${editing.cutoutNumber}` : "Add a cutout"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Cutout number *</Label>
                <Input value={draft.cutoutNumber} onChange={(e) => setDraft({ ...draft, cutoutNumber: e.target.value })} placeholder="407" className="font-mono" />
              </div>
              <div>
                <Label className="text-xs">Sheets in stock</Label>
                <Input type="number" min="0" value={draft.sheetsAvailable} onChange={(e) => setDraft({ ...draft, sheetsAvailable: e.target.value })} />
              </div>
            </div>
            <div>
              <Label className="text-xs">Design name</Label>
              <Input value={draft.designName} onChange={(e) => setDraft({ ...draft, designName: e.target.value })} placeholder="Joker With Gun" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Finish</Label>
                <Input value={draft.finish} onChange={(e) => setDraft({ ...draft, finish: e.target.value })} placeholder="3D Textured" />
              </div>
              <div>
                <Label className="text-xs">Other SKU codes</Label>
                <Input value={draft.aliases} onChange={(e) => setDraft({ ...draft, aliases: e.target.value })} placeholder="LP-3D-06, LC-07" className="font-mono text-xs" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Used for</Label>
              <div className="mt-1 flex flex-wrap gap-1">
                {GADGET_CHOICES.map((g) => {
                  const on = usableFor.includes(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setUsableFor(on ? usableFor.filter((x) => x !== g) : [...usableFor, g])}
                      className={`rounded-full border px-2 py-0.5 text-[11px] capitalize ${on ? "border-sky-600 bg-sky-600 text-white" : "hover:bg-muted"}`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Nothing picked = any gadget. A pre-cut phone design is phone only; the studio then offers only phone listings for it.
              </p>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Add every code this design is sold under. One design sold as "Only Top" and "Top + Keyboard Area"
              under two numbers is still one pile of sheets &mdash; listing both here keeps it that way.
            </p>
            {editing && (
              <p className="text-[11px] text-amber-700 dark:text-amber-400">
                Changing the number or the codes changes which listings draw on this pile. Stock on every
                affected variant is recalculated when you save.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={closeForm}>Cancel</Button>
            <Button disabled={saving || !draft.cutoutNumber.trim()} onClick={() => void saveForm()}>
              {saving && <Loader2Icon className="mr-1.5 size-4 animate-spin" />}
              {editing ? "Save changes" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "amber" }) {
  return (
    <div className={`rounded-xl border px-3 py-2 ${tone === "amber" ? "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40" : ""}`}>
      <div className="text-lg font-semibold tabular-nums">{value.toLocaleString()}</div>
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
    </div>
  );
}

/** A visible "still working" line, so a slow load never looks like a dead page. */
export function LoadingNote({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
      <Loader2Icon className="size-4 shrink-0 animate-spin" />
      <span>{text}</span>
    </div>
  );
}
