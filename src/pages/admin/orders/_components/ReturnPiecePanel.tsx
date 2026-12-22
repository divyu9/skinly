import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PackageCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { desk, Photo, when } from "@/pages/admin/meesho/common.tsx";

type Piece = { kind: "meesho"; id: string; brand: string; model: string; name: string; image: string; at: number; from: string; ref: string; variant?: string };
type Line = { index: number; pieces: Piece[] };
type Used = { index: number; kind: string; id: string; at: number };

/**
 * A returned piece that fits this order (owner, 22 Dec 2026): same design,
 * same phone, lying in Meesho returns.
 * The packer takes it instead of cutting a new skin; pressing the button marks
 * the piece used and gives the sheet the order took back to stock
 * (functions: meesho.ts returnsForOrder / useForOrder).
 */
export function ReturnPiecePanel({ order }: { order: any }) {
  const orderId = String(order?._id || "");
  const items: any[] = Array.isArray(order?.items) ? order.items : [];
  const live = !!order?.orderNumber && !["pending_payment", "shipped", "cancelled", "rto", "undelivered", "delivered", "refunded"].includes(String(order?.status || ""));
  const [lines, setLines] = useState<Line[]>([]);
  const [used, setUsed] = useState<Used[]>([]);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    if (!orderId || !live || !items.some((it) => it?.phoneModel)) return;
    let alive = true;
    desk("returnsForOrder", { orderId }).then((r) => { if (alive) { setLines(r.lines || []); setUsed(r.used || []); } }).catch(() => {});
    return () => { alive = false; };
  }, [orderId, live, again]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!live || (!lines.length && !used.length)) return null;

  const take = async (index: number, p: Piece) => {
    if (!window.confirm(`Pack line ${index + 1} with this returned piece?\n\n${p.name} · ${p.brand} ${p.model}\n\nIt leaves returns (and Meesho/Clearance), and the sheet this order took goes back to stock.`)) return;
    setBusy(true);
    try {
      const r = await desk("useForOrder", { orderId, index, kind: p.kind, id: p.id });
      if (r.stockError) toast.warning(r.stockError); else toast.success("Marked · pack the returned piece, don't cut a new one");
      setAgain((n) => n + 1);
    } catch (e: any) { toast.error(e?.message || "Could not mark it"); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-3 rounded-xl border-2 border-orange-500 bg-orange-50 p-4 text-orange-950">
      <h3 className="flex items-center gap-2 text-lg font-bold"><PackageCheckIcon className="size-5" /> Ready in returns: don't cut new</h3>
      {used.map((u, i) => (
        <p key={`u${i}`} className="text-sm font-semibold">Line {u.index + 1} ({items[u.index]?.productTitle || ""}): use the returned piece, marked {when(u.at)}.</p>
      ))}
      {lines.map((l) => {
        const it = items[l.index] || {};
        const left = (Number(it.quantity) || 1) - used.filter((u) => u.index === l.index).length;
        if (left <= 0) return null;
        return (
          <div key={l.index} className="space-y-2">
            <p className="text-sm font-semibold">Line {l.index + 1}: {it.productTitle} · {it.phoneBrand} {it.phoneModel}{it.variant ? ` · ${it.variant}` : ""}</p>
            {l.pieces.map((p) => (
              <div key={p.id} className="flex items-center gap-3 rounded-lg border border-orange-300 bg-background p-2 text-foreground">
                <Photo src={p.image} className="size-16" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">{p.name}</p>
                  <p>{p.brand} {p.model}{p.variant ? ` · ${p.variant}` : ""}</p>
                  <p className="text-xs text-muted-foreground">{p.from} · {when(p.at)}{p.ref ? ` · ${p.ref}` : ""}</p>
                </div>
                <Button className="h-10 shrink-0" disabled={busy} onClick={() => void take(l.index, p)}>Use this</Button>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
