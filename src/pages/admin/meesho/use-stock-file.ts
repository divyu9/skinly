import { useCallback, useEffect, useState } from "react";
import { bringUpToDate, linkByName, planSheet, readStockSheet, writeStockSheet, type Known, type Links, type Plan, type Sheet, type SheetPiece, type Unknown } from "./files.ts";

/**
 * Meesho's inventory file, chosen once and kept in this browser (IndexedDB).
 * Every later sheet is made from it: counts set by a sheet that was uploaded
 * are remembered, and sales come off through the labels (salesSince). A new
 * file is needed only when listings were added, or stock was changed on
 * Meesho by hand.
 */
type Saved = { name: string; blob: Blob; at: number; known: Known };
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

type Desk = (action: string, data?: Record<string, unknown>) => Promise<any>;

export function useStockFile(desk: Desk, link: (l: Links) => Promise<void>) {
  const [ask, setAsk] = useState<Unknown[]>([]);
  const [saved, setSaved] = useState<Saved | null | undefined>(undefined);
  const [pending, setPending] = useState<Pending | null>(null);
  useEffect(() => {
    void Promise.all([read<Saved>("file"), read<Pending>("pending")])
      .then(([f, p]) => { setSaved(f || null); setPending(p || null); })
      .catch(() => setSaved(null));
  }, []);

  /** The file as it stands now, and the designs the website has run out of. */
  const open = useCallback(async (f?: File): Promise<{ sheet: Sheet; empty: string[] }> => {
    let s = saved || null;
    if (f) {
      s = { name: f.name, blob: f, at: Math.min(Date.now(), f.lastModified || Date.now()), known: {} };
      await parse(s); // refused here if it isn't Meesho's
    }
    if (!s) throw new Error("Choose Meesho's inventory file first");
    const times = [s.at, ...Object.values(s.known).map((k) => k.at)];
    const [sheet, d] = await Promise.all([parse(s), desk("sheetData", { since: Math.min(...times) })]);
    if (f) { await write("file", s); setSaved(s); }
    // SKUs that are only a number: linked by product name here, the rest asked on the page.
    const byName = linkByName(sheet);
    if (Object.keys(byName.found).length) await link(byName.found);
    setAsk(byName.ask);
    return { sheet: bringUpToDate(sheet, s.at, s.known, d.sales), empty: d.codes };
  }, [saved, desk, link]);

  const download = useCallback(async (sheet: Sheet, plan: Plan) => {
    const url = URL.createObjectURL(await writeStockSheet(sheet, plan));
    const a = document.createElement("a");
    a.href = url; a.download = `Meesho-Stock-${new Date().toLocaleDateString("en-CA")}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const p: Pending = { pieces: plan.settled, known: Object.fromEntries([...plan.changes.values()].map((c) => [c.row.sku, c.to])), at: Date.now() };
    await write("pending", p);
    setPending(p);
  }, []);

  const uploaded = useCallback(async () => {
    if (!pending) return;
    for (let i = 0; i < pending.pieces.length; i += 400) await desk("sheetUploaded", { pieces: pending.pieces.slice(i, i + 400) });
    if (saved) {
      const known = { ...saved.known };
      for (const [sku, stock] of Object.entries(pending.known)) known[sku] = { stock, at: pending.at };
      const s = { ...saved, known };
      await write("file", s);
      setSaved(s);
    }
    await write("pending", null);
    setPending(null);
  }, [pending, saved, desk]);

  /** Meesho's product name for each SKU, from the saved file (none on a device without it). */
  const productNames = useCallback(async () => (saved ? new Map((await parse(saved)).rows.map((r) => [r.sku, r.name])) : new Map<string, string>()), [saved]);
  /** Every Meesho listing in the saved file, with number-only SKUs read through their links. */
  const rows = useCallback(async () => (saved ? bringUpToDate(await parse(saved), saved.at, {}, []).rows : []), [saved]);
  const discard = useCallback(async () => { await write("pending", null); setPending(null); }, []);
  return { saved, pending, ask, open, download, uploaded, discard, productNames, rows };
}
export type StockFile = ReturnType<typeof useStockFile>;

const CODE = /^([A-Z]{1,2})-?0*(\d{1,4})$/;
export const tidyCode = (c: string) => { const m = CODE.exec(c.trim().toUpperCase()); return m ? `${m[1]}-${m[2]}` : null; };
/** Finished on the website, still for sale on Meesho. */
export function finishedOnSale(sheet: Sheet, empty: string[]): string[] {
  const live = new Set(sheet.rows.filter((r) => r.stock > 0).map((r) => r.design));
  return [...new Set(empty.map((c) => tidyCode(c) || c))].filter((c) => live.has(c));
}
/** The finished designs, from the live shelf: a design set to 0 a moment ago is in. */
export function finishedCodes(list: Array<{ key: string; has: boolean }>): string[] {
  const has = new Set(list.filter((d) => d.has).map((d) => d.key));
  return [...new Set(list.map((d) => d.key))].filter((k) => !has.has(k));
}
/** Listings this plan changes that the sheet already downloaded doesn't have, or has with another number. */
export const notIn = (pending: Pending, plan: Plan) => [...plan.changes.values()].filter((c) => pending.known[c.row.sku] !== c.to).length;
export const planAll = (sheet: Sheet, empty: string[], pieces: SheetPiece[], refill: Set<string>) => planSheet(sheet, pieces, finishedOnSale(sheet, empty), [], refill);
