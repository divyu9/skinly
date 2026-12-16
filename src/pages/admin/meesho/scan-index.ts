import { useCallback, useEffect, useRef, useState } from "react";
import { desk } from "./common.tsx";
import type { Ret, Sale } from "./files.ts";
import { read, write } from "./use-stock-file.ts";

/**
 * The page's own copy of every parcel of the last 60 days, so a scan answers
 * at once instead of asking the server (which took 3 to 4 seconds). It opens
 * from this browser's saved copy and then asks only for what changed.
 */
export type Look = {
  sku: string; name: string; design: string; finish: string; brand: string; model: string; modelId: string; image: string;
  known: boolean; listed: boolean; candidates: Array<{ id: string; brand: string; model: string }>;
};
export type Known = { awb: string; orderNos: string[]; lines: Array<{ sku: string; qty: number; orderNo: string }>; look: Look[] | null; ret: Ret | null; sale: Sale | null; returnAwb: boolean; addedAt: number };
export type Done = { at: number; how: string };
type Saved = { v: number; at: number; parcels: Known[]; done: Array<[string, Done]> };

/** The parcel, not the AWB: a customer return carries a new AWB for the same order (functions/src/meesho.ts returnKey). */
export const returnKey = (awb: string, orderNos: string[]) => (orderNos.length ? [...orderNos].sort()[0] : awb) || awb;

export function useScanIndex() {
  const map = useRef(new Map<string, Known>());
  const byOrder = useRef(new Map<string, string>());
  const done = useRef(new Map<string, Done>());
  const at = useRef(0);
  const [count, setCount] = useState(0);
  const [rev, setRev] = useState(0); // moves when parcels changed, also when their number did not
  const running = useRef<Promise<void> | null>(null);

  const add = (ps: Known[]) => { for (const p of ps) { map.current.set(p.awb, p); for (const o of p.orderNos) byOrder.current.set(o, p.awb); } };
  const refresh = useCallback((): Promise<void> => {
    running.current ??= (async () => {
      const r = await desk("index", { since: at.current });
      if (r.full) { map.current.clear(); byOrder.current.clear(); done.current.clear(); }
      add(r.parcels);
      for (const d of r.done) done.current.set(d.key, { at: d.at, how: d.how });
      // The server works out 120 new parcels a call: the rest come with the next one.
      const more = r.parcels.length > 120 && r.parcels.some((p: Known) => !p.look);
      if (!more) at.current = r.at;
      setCount(map.current.size);
      if (r.parcels.length || r.done.length) setRev((n) => n + 1);
      const s: Saved = { v: 2, at: at.current, parcels: [...map.current.values()], done: [...done.current] };
      void write("index", s).catch(() => {});
    })().finally(() => { running.current = null; });
    return running.current;
  }, []);
  useEffect(() => {
    void read<Saved>("index").catch(() => undefined).then((s) => {
      // After a week the old parcels are dropped by reading it all again.
      if (s && s.v === 2 && Date.now() - s.at < 7 * 86400_000) { add(s.parcels); done.current = new Map(s.done); at.current = s.at; setCount(map.current.size); }
      return refresh();
    }).catch(() => {});
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh().catch(() => {}); }, 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const find = useCallback((raw: string): { parcel: Known; done: Done | null } | null => {
    const code = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    const p = map.current.get(code.replace(/_/g, "")) || map.current.get(byOrder.current.get(code) || byOrder.current.get(`${code}_1`) || "");
    return p ? { parcel: p, done: done.current.get(returnKey(p.awb, p.orderNos)) || null } : null;
  }, []);
  const mark = useCallback((key: string, d: Done | null) => { if (d) done.current.set(key, d); else done.current.delete(key); }, []);
  /** Every parcel, and whether it came back here (Insights). */
  const all = useCallback(() => ({ parcels: [...map.current.values()], done: done.current }), []);
  return { find, mark, refresh, count, rev, all };
}
export type ScanIndex = ReturnType<typeof useScanIndex>;
