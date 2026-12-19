import { useCallback, useEffect, useRef, useState } from "react";
import { bringUpToDate, linkByName, planSheet, readStockSheet, writeStockSheet, type Known, type Level, type Links, type Plan, type Sheet, type SheetPiece, type Unknown } from "./files.ts";

/**
 * Meesho's inventory file, chosen once and kept on the server, so every
 * browser and phone makes the same sheet; this browser's copy (IndexedDB) only
 * saves fetching it again.
 * Every later sheet is made from it: counts set by a sheet that was uploaded
 * are remembered, and sales come off through the labels (salesSince). A new
 * file is needed only when listings were added, or stock was changed on
 * Meesho by hand.
 */
type Saved = { id?: string; name: string; blob: Blob; at: number; known: Known };
/** Downloaded, and waiting for "I uploaded it". */
export type Pending = { pieces: Array<{ id: string; onMeesho: boolean }>; known: Record<string, number>; at: number };
const DB = "skinly-meesho", STORE = "kv";

function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => { resolve(req.result as T); open.result.close(); };
      tx.onerror = tx.onabort = () => { reject(tx.error); open.result.close(); };
    };
  });
}
export const read = <T,>(key: string) => idb<T | undefined>("readonly", (s) => s.get(key));
export const write = (key: string, v: unknown) => idb<void>("readwrite", (s) => (v === null ? s.delete(key) : s.put(v, key)));

/** Unpacking 23,000 listings takes a moment: done once per file, not at every tab. */
let parsed: { blob: Blob; sheet: Promise<Sheet> } | null = null;
function parse(s: Saved): Promise<Sheet> {
  if (parsed?.blob !== s.blob) {
    const sheet = readStockSheet(new File([s.blob], s.name));
    parsed = { blob: s.blob, sheet };
    sheet.catch(() => { parsed = null; });
  }
  return parsed.sheet;
}

const toBase64 = (b: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = () => no(r.error);
  r.readAsDataURL(b);
});
const fromBase64 = (s: string) => new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]);

async function saveSheet(sheet: Sheet, plan: Pick<Plan, "changes">, at: number) {
  const url = URL.createObjectURL(await writeStockSheet(sheet, plan));
  const a = document.createElement("a");
  a.href = url; a.download = `Meesho-Stock-${new Date(at).toLocaleDateString("en-CA")}.xlsx`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

type Desk = (action: string, data?: Record<string, unknown>) => Promise<any>;

export function useStockFile(desk: Desk, link: (l: Links) => Promise<void>) {
  const [ask, setAsk] = useState<Unknown[]>([]);
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState("");
  // The file in use, also for a handler that began before it was chosen.
  const cur = useRef<Saved | null>(null);
  const keep = useCallback(async (s: Saved, p: Pending | null) => {
    cur.current = s;
    await Promise.all([write("file", s), write("pending", p)]).catch(() => {}); // a full or private browser still has it open
    setSaved(s); setPending(p);
  }, []);
  /** Sends the file to the server. `handover`: this browser's old copy, taken only when the server has none or an older one. */
  const send = useCallback(async (s: Saved, p: Pending | null, handover: boolean) => {
    const r = await desk("saveStockFile", { name: s.name, at: s.at, known: s.known, pending: p, handover, data: await toBase64(s.blob) });
    return r.id as string;
  }, [desk]);
  useEffect(() => {
    let alive = true, last = 0;
    const sync = async () => {
      last = Date.now();
      const [f, p] = await Promise.all([read<Saved>("file"), read<Pending>("pending")]).catch(() => [undefined, undefined] as const);
      if (f && alive && !cur.current) { cur.current = f; setSaved(f); setPending(p || null); }
      try {
        let r = await desk("stockState", { have: f?.id || "" });
        // Chosen before the server kept it: hand it over once.
        if (f && !f.id && (!r.file || r.file.at < f.at)) {
          const id = await send(f, p || null, true);
          if (id) { if (alive) await keep({ ...f, id }, p || null); return; }
          r = await desk("stockState", {});
        }
        if (!alive) return;
        setError("");
        if (!r.file) { if (!f) setSaved(null); return; }
        const c = cur.current;
        // Nothing new: the same objects stay, so the sheet isn't read again.
        if (c?.id === r.file.id && JSON.stringify(c!.known) === JSON.stringify(r.known)) { await write("pending", r.pending).catch(() => {}); setPending(r.pending); return; }
        const blob = c?.id === r.file.id ? c!.blob : r.data ? fromBase64(r.data) : f!.blob;
        await keep({ ...r.file, blob, known: r.known }, r.pending);
      } catch (e: any) {
        if (!alive) return;
        setError(e?.message || "Could not read Meesho's inventory file");
        if (!f) setSaved((x) => x || null);
      }
    };
    void sync();
    // Another browser may have made or marked a sheet meanwhile.
    const back = () => { if (document.visibilityState === "visible" && Date.now() - last > 20_000) void sync(); };
    document.addEventListener("visibilitychange", back);
    return () => { alive = false; document.removeEventListener("visibilitychange", back); };
  }, [desk, keep, send]);

  /** The file as it stands now, and the designs the website has run out of. */
  const open = useCallback(async (f?: File): Promise<{ sheet: Sheet; empty: string[] }> => {
    let s = saved || null;
    if (f) {
      s = { name: f.name, blob: f, at: Math.min(Date.now(), f.lastModified || Date.now()), known: {} };
      const had = cur.current ? (await parse(cur.current).catch(() => null))?.rows.length || 0 : 0;
      const got = (await parse(s)).rows.length; // refused here if it isn't Meesho's
      // The sheets made here hold only the changed listings: as the inventory file, every other listing would be lost.
      if (/^Meesho-(Stock|TEST)/i.test(f.name) || got < had / 2) {
        throw new Error(`This file has only ${got.toLocaleString("en-IN")} listings. It is a stock sheet, not Meesho's full inventory file. Download the full file on Meesho (Inventory, Bulk Stock Update).`);
      }
    }
    if (!s) throw new Error("Choose Meesho's inventory file first");
    const times = [s.at, ...Object.values(s.known).map((k) => k.at)];
    const [sheet, d] = await Promise.all([parse(s), desk("sheetData", { since: Math.min(...times) })]);
    if (f) { const id = await send(s, null, false); s = { ...s, id }; await keep(s, null); }
    // SKUs that are only a number: linked by product name here, the rest asked on the page.
    const byName = linkByName(sheet);
    if (Object.keys(byName.found).length) await link(byName.found);
    setAsk(byName.ask);
    return { sheet: bringUpToDate(sheet, s.at, s.known, d.sales), empty: d.codes };
  }, [saved, desk, link, keep, send]);

  const download = useCallback(async (sheet: Sheet, plan: Plan) => {
    const p: Pending = { pieces: plan.settled, known: Object.fromEntries([...plan.changes.values()].map((c) => [c.row.sku, c.to])), at: Date.now() };
    // Saved first: a sheet the server doesn't know of could never be marked as uploaded.
    await desk("saveStockSheet", { id: cur.current?.id, pending: p });
    await saveSheet(sheet, plan, p.at);
    await write("pending", p).catch(() => {});
    setPending(p);
  }, [desk]);

  /** The waiting sheet once more, for one that was lost. Nothing is counted again. */
  const redownload = useCallback(async () => {
    if (!pending || !cur.current) return;
    const sheet = await parse(cur.current);
    await saveSheet(sheet, sheetAgain(sheet, pending), pending.at);
  }, [pending]);

  const uploaded = useCallback(async () => {
    if (!pending) return;
    for (let i = 0; i < pending.pieces.length; i += 400) await desk("sheetUploaded", { pieces: pending.pieces.slice(i, i + 400) });
    const r = await desk("saveStockSheet", { id: cur.current?.id, done: true, at: pending.at });
    if (cur.current) await keep({ ...cur.current, known: r.known }, null);
  }, [pending, desk, keep]);

  /** Meesho's product name for each SKU, from the saved file (none on a device without it). */
  const productNames = useCallback(async () => (saved ? new Map((await parse(saved)).rows.map((r) => [r.sku, r.name])) : new Map<string, string>()), [saved]);
  /** Every Meesho listing in the saved file, with number-only SKUs read through their links. */
  const rows = useCallback(async () => (saved ? bringUpToDate(await parse(saved), saved.at, {}, []).rows : []), [saved]);
  const discard = useCallback(async () => { await desk("saveStockSheet", { id: cur.current?.id, pending: null }); await write("pending", null).catch(() => {}); setPending(null); }, [desk]);
  return { saved, pending, error, ask, open, download, redownload, uploaded, discard, productNames, rows };
}
export type StockFile = ReturnType<typeof useStockFile>;

const CODE = /^([A-Z]{1,2})-?0*(\d{1,4})$/;
export const tidyCode = (c: string) => { const m = CODE.exec(c.trim().toUpperCase()); return m ? `${m[1]}-${m[2]}` : null; };
/** Finished on the website, still for sale on Meesho. */
export function finishedOnSale(sheet: Sheet, empty: string[]): string[] {
  const live = new Set(sheet.rows.filter((r) => r.stock > 0).map((r) => r.design));
  return [...new Set(empty.map((c) => tidyCode(c) || c))].filter((c) => live.has(c));
}
/** Of those, the ones a sheet must lower: a design whose only count on Meesho is a returned piece is right as it is. */
export function mustZero(sheet: Sheet, empty: string[], pieces: SheetPiece[]): string[] {
  const all = finishedOnSale(sheet, empty);
  const down = new Set(planSheet(sheet, pieces, all, []).items.zeroed.filter((i) => i.to < i.row.stock).map((i) => i.row.design));
  return all.filter((c) => down.has(c));
}
/** The finished designs, from the live shelf: a design set to 0 a moment ago is in. */
export function finishedCodes(list: Array<{ key: string; has: boolean }>): string[] {
  const has = new Set(list.filter((d) => d.has).map((d) => d.key));
  return [...new Set(list.map((d) => d.key))].filter((k) => !has.has(k));
}
/** The sheet downloaded last, as it was: the same listings and numbers (each SKU is in Meesho's file once). */
export function sheetAgain(sheet: Sheet, pending: Pending): Pick<Plan, "changes"> {
  return { changes: new Map(sheet.rows.filter((r) => r.sku in pending.known).map((row) => [row.r, { row, to: pending.known[row.sku] }])) };
}
/** Listings this plan changes that the sheet already downloaded doesn't have, or has with another number. */
export const notIn = (pending: Pending, plan: Plan) => [...plan.changes.values()].filter((c) => pending.known[c.row.sku] !== c.to).length;
export const planAll = (sheet: Sheet, empty: string[], pieces: SheetPiece[], refill: Set<string>, level: (design: string) => Level) => planSheet(sheet, pieces, finishedOnSale(sheet, empty), [], refill, level);
