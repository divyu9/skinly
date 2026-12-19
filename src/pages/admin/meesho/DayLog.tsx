import { useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";

export type DayGroup<T> = { day: string; rows: T[] };
/** The day here, as 2026-12-19. */
export const dayKey = (t: number) => new Date(t).toLocaleDateString("en-CA");
/** Rows by day, newest day first; the rows keep their order. */
export function byDay<T>(rows: T[], at: (r: T) => number): Array<DayGroup<T>> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = dayKey(at(r)); const g = m.get(k); if (g) g.push(r); else m.set(k, [r]); }
  return [...m].map(([day, rs]) => ({ day, rows: rs })).sort((a, b) => b.day.localeCompare(a.day));
}

/** One line a day (the date, how many, what they were); a click opens that day's cards. */
export function DayLog<T>({ days, unit, sub, children, opened }: { days: Array<DayGroup<T>>; unit: [one: string, many: string]; sub: (rows: T[]) => string; children: (rows: T[]) => ReactNode; opened?: string }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(opened ? [opened] : []));
  const flip = (d: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(d)) n.add(d); return n; });
  return (
    <div className="space-y-2">
      {days.map(({ day, rows }) => {
        const is = open.has(day), date = new Date(`${day}T00:00:00`);
        return (
          <section key={day} className="rounded-xl border-2">
            <button type="button" aria-expanded={is} onClick={() => flip(day)} className="flex min-h-14 w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1">
                <span className="block font-bold">{day === dayKey(Date.now()) ? "Today, " : ""}{date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</span>
                <span className="block text-sm text-muted-foreground">{sub(rows)}</span>
              </span>
              <span className="shrink-0 text-right"><b className="text-2xl tabular-nums">{rows.length}</b> <span className="text-sm">{unit[rows.length === 1 ? 0 : 1]}</span></span>
              <ChevronDownIcon className={`size-5 shrink-0 transition-transform ${is ? "rotate-180" : ""}`} />
            </button>
            {is && <div className="border-t-2 px-4 pb-2">{children(rows)}</div>}
          </section>
        );
      })}
    </div>
  );
}
