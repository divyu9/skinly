import { useEffect, useMemo, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { db } from "@/lib/firebase-db";
import { tidyCode } from "./use-stock-file.ts";

/** Less roll than this (metres) doesn't make a phone skin: ROLL_EMPTY_M in functions/src/meesho.ts. */
const ROLL_EMPTY_M = 0.2;
export type DesignStock = { code: string; key: string; name: string; finish: string; left: number; unit: "sheets" | "m"; has: boolean; image: string };

/** What the shelf holds, live: every order and label upload shows here as it happens. */
export function useDesignStock() {
  const [cut, setCut] = useState<DesignStock[] | null>(null);
  const [roll, setRoll] = useState<DesignStock[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const bad = (e: Error) => setError(e.message || "Could not read the stock");
    const row = (x: any, code: string, left: number, unit: "sheets" | "m"): DesignStock => ({
      code, key: tidyCode(code) || code, name: String(x.designName || ""), finish: String(x.finish || ""), left, unit,
      has: unit === "sheets" ? left >= 1 : left > ROLL_EMPTY_M, image: String(x.flatImageUrl || x.rawImageUrl || ""),
    });
    const a = onSnapshot(collection(db, "cutoutInventory"), (s) => setCut(s.docs.map((d) => d.data() as any).filter((x) => x.cutoutNumber)
      .map((x) => row(x, String(x.cutoutNumber).trim().toUpperCase(), Number(x.sheetsAvailable) || 0, "sheets"))), bad);
    const b = onSnapshot(collection(db, "rollInventory"), (s) => setRoll(s.docs.map((d) => d.data() as any).filter((x) => x.rNumber)
      .map((x) => row(x, String(x.rNumber).trim().toUpperCase(), Math.round((Number(x.metersAvailable) || 0) * 100) / 100, "m"))), bad);
    return () => { a(); b(); };
  }, []);
  const list = useMemo(() => (cut && roll ? [...cut, ...roll].sort((x, y) => x.code.localeCompare(y.code, "en", { numeric: true })) : null), [cut, roll]);
  const byKey = useMemo(() => new Map((list || []).map((d) => [d.key, d])), [list]);
  return { list, byKey, error };
}
/** How many phone skins can still be cut from a design. A roll gives about one for each 20 cm. */
export const skinsLeft = (d?: DesignStock) => (!d?.has ? 0 : d.unit === "sheets" ? Math.floor(d.left) : Math.max(1, Math.floor(d.left / ROLL_EMPTY_M + 1e-6)));
export type Shelf = ReturnType<typeof useDesignStock>;
