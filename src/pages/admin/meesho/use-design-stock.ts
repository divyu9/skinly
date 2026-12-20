import { useEffect, useMemo, useState } from "react";
import { collection, doc, onSnapshot, runTransaction } from "firebase/firestore";
import { db } from "@/lib/firebase-db";
import { tidyCode } from "./use-stock-file.ts";

/** Less roll than this (metres) doesn't make a phone skin: ROLL_EMPTY_M in functions/src/meesho.ts. */
const ROLL_EMPTY_M = 0.2;
/** `backAt`: when the admin last said the design is in stock again, so the next sheet puts it back on Meesho (compareStock). */
export type DesignStock = { id: string; backAt: number; code: string; key: string; name: string; finish: string; left: number; unit: "sheets" | "m"; has: boolean; image: string };

const enough = (left: number, unit: DesignStock["unit"]) => (unit === "sheets" ? left >= 1 : left > ROLL_EMPTY_M);
export const stockText = (n: number, unit: DesignStock["unit"]) => `${n} ${unit === "m" ? "m" : n === 1 ? "sheet" : "sheets"}`;

const place = (d: DesignStock) => (d.unit === "sheets" ? { ref: doc(db, "cutoutInventory", d.id), field: "sheetsAvailable" } : { ref: doc(db, "rollInventory", d.id), field: "metersAvailable" });
/**
 * Sets a design's stock by hand. stockHistory.ts sees the change, writes it in
 * the stock history and recounts every listing made from the design.
 * Refused when an order took some after the edit began (`from`).
 */
export async function saveStock(d: DesignStock, from: number, to: number) {
  const { ref, field } = place(d);
  return runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error(`${d.code} is no longer in the stock list`);
    const now = Math.round((Number(s.data()[field]) || 0) * 100) / 100;
    if (now !== from) throw new Error(`${d.code} is ${stockText(now, d.unit)} now, not ${from}: it changed while you were editing. Nothing was saved. Count again.`);
    const has = enough(to, d.unit), back = has && !enough(now, d.unit);
    tx.update(ref, { [field]: to, updatedAt: Date.now(), ...(back ? { meeshoBackAt: Date.now() } : {}) });
    return { left: to, has, back };
  });
}
/** The sheets are really here: the next Meesho sheet puts the design back on sale. */
export async function putBack(d: DesignStock) {
  const { ref } = place(d);
  await runTransaction(db, async (tx) => { await tx.get(ref); tx.update(ref, { meeshoBackAt: Date.now() }); });
}

/** What the shelf holds, live: every order and label upload shows here as it happens. */
export function useDesignStock() {
  const [cut, setCut] = useState<DesignStock[] | null>(null);
  const [roll, setRoll] = useState<DesignStock[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const bad = (e: Error) => setError(e.message || "Could not read the stock");
    const row = (id: string, x: any, code: string, left: number, unit: "sheets" | "m"): DesignStock => ({
      id, backAt: Number(x.meeshoBackAt) || 0, code, key: tidyCode(code) || code, name: String(x.designName || ""), finish: String(x.finish || ""), left, unit,
      has: enough(left, unit), image: String(x.flatImageUrl || x.rawImageUrl || ""),
    });
    const a = onSnapshot(collection(db, "cutoutInventory"), (s) => setCut(s.docs.map((d) => ({ id: d.id, x: d.data() as any })).filter(({ x }) => x.cutoutNumber)
      .map(({ id, x }) => row(id, x, String(x.cutoutNumber).trim().toUpperCase(), Number(x.sheetsAvailable) || 0, "sheets"))), bad);
    const b = onSnapshot(collection(db, "rollInventory"), (s) => setRoll(s.docs.map((d) => ({ id: d.id, x: d.data() as any })).filter(({ x }) => x.rNumber)
      .map(({ id, x }) => row(id, x, String(x.rNumber).trim().toUpperCase(), Math.round((Number(x.metersAvailable) || 0) * 100) / 100, "m"))), bad);
    return () => { a(); b(); };
  }, []);
  const list = useMemo(() => (cut && roll ? [...cut, ...roll].sort((x, y) => x.code.localeCompare(y.code, "en", { numeric: true })) : null), [cut, roll]);
  const byKey = useMemo(() => new Map((list || []).map((d) => [d.key, d])), [list]);
  return { list, byKey, error };
}
/** How many phone skins can still be cut from a design. A roll gives about one for each 20 cm. */
export const skinsLeft = (d?: DesignStock) => (!d?.has ? 0 : d.unit === "sheets" ? Math.floor(d.left) : Math.max(1, Math.floor(d.left / ROLL_EMPTY_M + 1e-6)));
export type Shelf = ReturnType<typeof useDesignStock>;
