import { useState } from "react";
import { toast } from "sonner";
import { LoaderIcon, MinusIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { fail } from "./common.tsx";
import { saveStock, stockText, type DesignStock } from "./use-design-stock.ts";

/** A design's stock, changed where it is shown: − and +, or type the count, then Save (one write, however many taps). */
export function StockEdit({ d, low, onMeesho, save = saveStock }: { d: DesignStock; low: boolean; onMeesho: boolean; save?: typeof saveStock }) {
  // `from`: the stock when the edit began, so a sale meanwhile isn't overwritten.
  const [draft, setDraft] = useState<{ text: string; from: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const metres = d.unit === "m", step = metres ? 0.2 : 1;
  const text = draft ? draft.text : String(d.left);
  const n = text.trim() === "" ? NaN : Number(text);
  const ok = Number.isFinite(n) && n >= 0 && n <= 9999 && (metres || Number.isInteger(n));
  const changed = !!draft && n !== draft.from;
  const type = (t: string) => setDraft({ text: t, from: draft ? draft.from : d.left });
  const move = (by: number) => type(String(Math.max(0, Math.round(((ok ? n : d.left) + by) * 100) / 100)));
  const done = async () => {
    if (!draft || !ok || !changed || busy) return;
    setBusy(true);
    try {
      const now = await save(d, draft.from, n);
      toast.success(`${d.code}: ${stockText(draft.from, d.unit)} → ${stockText(now.left, d.unit)}. The website follows in a moment.`, {
        description: !onMeesho ? undefined : !now.has ? "The next Meesho stock sheet takes it off sale there." : now.back ? "The next Meesho stock sheet puts it back on sale there." : undefined,
      });
      setDraft(null);
    } catch (e) { setDraft(null); fail(e); } finally { setBusy(false); }
  };
  return (
    <form className="inline-flex flex-col items-end gap-1" onSubmit={(e) => { e.preventDefault(); void done(); }}>
      <div className="flex items-center gap-1">
        <Button type="button" size="icon" variant="outline" className="size-10 md:size-8" aria-label={`Less ${d.code}`} disabled={busy || (ok && n <= 0)} onClick={() => move(-step)}><MinusIcon className="size-4" /></Button>
        <Input value={text} inputMode={metres ? "decimal" : "numeric"} disabled={busy} aria-label={`Stock of ${d.code}`} aria-invalid={!ok} onFocus={(e) => e.target.select()}
          onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setDraft(null); }}
          className={`h-10 w-16 px-1 text-center text-lg font-bold tabular-nums md:h-8 ${changed ? "border-primary" : !d.has ? "text-destructive" : low ? "text-amber-700" : ""}`} />
        <Button type="button" size="icon" variant="outline" className="size-10 md:size-8" aria-label={`More ${d.code}`} disabled={busy} onClick={() => move(step)}><PlusIcon className="size-4" /></Button>
        <span className="w-10 text-left text-xs font-normal">{metres ? "m" : n === 1 ? "sheet" : "sheets"}</span>
      </div>
      {draft && (changed || !ok) && (
        <div className="flex gap-1">
          <Button type="button" size="sm" variant="ghost" className="h-10 md:h-8" disabled={busy} onClick={() => setDraft(null)}>Cancel</Button>
          <Button type="submit" size="sm" className="h-10 md:h-8" disabled={busy || !ok}>{busy && <LoaderIcon className="mr-1 size-4 animate-spin" />}Save</Button>
        </div>
      )}
    </form>
  );
}
