import { useMemo } from "react";
import { ChevronDownIcon } from "lucide-react";
import { listingDevice, meeshoNames, type Plan, type PlanItem, type Sheet, type Why } from "./files.ts";
import type { Shelf } from "./use-design-stock.ts";

/** A design by both its names: Meesho's in pink, Skinly's in green. */
export function DesignNames({ design, meesho, skinly }: { design: string; meesho?: string; skinly?: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-sm font-bold">{design}</span>
      {meesho && <span className="rounded-md bg-pink-100 px-2 py-0.5 text-xs font-semibold text-pink-900"><span className="sr-only">Meesho: </span>{meesho}</span>}
      {skinly && <span className="rounded-md bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-900"><span className="sr-only">Skinly: </span>{skinly}</span>}
    </span>
  );
}
export const NamesKey = () => (
  <p className="flex items-center gap-3 text-xs text-muted-foreground">
    <span className="flex items-center gap-1"><span className="size-3 rounded-sm bg-pink-200" /> Meesho name</span>
    <span className="flex items-center gap-1"><span className="size-3 rounded-sm bg-green-200" /> Skinly name</span>
  </p>
);

const WHY: Array<[Why, (n: number) => string]> = [
  ["added", (n) => `returned ${n === 1 ? "piece" : "pieces"} added`],
  ["removed", (n) => `sold or removed ${n === 1 ? "piece" : "pieces"} taken off`],
  ["zeroed", (n) => `${n === 1 ? "listing" : "listings"} of finished designs lowered`],
  ["refilled", (n) => `${n === 1 ? "phone" : "phones"} raised, so one order doesn't take ${n === 1 ? "it" : "them"} off sale`],
  ["lowered", (n) => `${n === 1 ? "phone" : "phones"} down to 1, because only a few skins of the design are left`],
  ["restocked", (n) => `${n === 1 ? "listing" : "listings"} of restocked designs set`],
];

/** What the sheet will change: each reason opens to its designs, and each design to its phones. */
export function PlanList({ plan, sheet, shelf }: { plan: Plan; sheet: Sheet; shelf: Shelf }) {
  const names = useMemo(() => meeshoNames(sheet), [sheet]);
  return (
    <div className="space-y-2">
      {WHY.filter(([k]) => (k !== "restocked" && k !== "lowered") || plan.items[k].length).map(([why, text]) => {
        const items = plan.items[why];
        const groups = new Map<string, PlanItem[]>();
        for (const i of items) { const k = i.row.design || i.row.sku; groups.set(k, [...(groups.get(k) || []), i]); }
        const head = <span className="text-sm"><b className="tabular-nums">{items.length.toLocaleString("en-IN")}</b> {text(items.length)}</span>;
        if (!items.length) return <p key={why} className="px-3 py-1.5 text-muted-foreground">{head}</p>;
        return (
          <details key={why} className="group rounded-lg border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
              {head}<ChevronDownIcon className="size-4 shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <div className="space-y-3 border-t p-3">
              <NamesKey />
              {[...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "en", { numeric: true })).map(([design, list]) => (
                <div key={design}>
                  <DesignNames design={design} meesho={list[0].row.design ? names.get(design) : list[0].row.name} skinly={shelf.byKey.get(design)?.name} />
                  <ul className="mt-1 max-h-48 overflow-y-auto pl-1 text-sm text-muted-foreground">
                    {list.map((i, n) => (
                      <li key={n} className="flex justify-between gap-3 py-0.5"><span className="min-w-0 break-words">{listingDevice(i.row)}</span><span className="shrink-0 tabular-nums">{i.row.stock} → <b className="text-foreground">{i.to}</b></span></li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>
        );
      })}
      {plan.same > 0 && <p className="px-3 py-1.5 text-sm text-muted-foreground"><b className="tabular-nums">{plan.same}</b> {plan.same === 1 ? "listing" : "listings"} sold lately, written again with the same number to be sure Meesho has it.</p>}
      {!plan.changes.size && !plan.settled.length && <p className="rounded-lg bg-green-50 px-3 py-2 text-sm font-semibold text-green-900">Meesho's stock is right. There is nothing to upload.</p>}
      {plan.notFound.length > 0 && (
        <div className="text-sm text-amber-800"><p className="font-medium">Not in the inventory file, so not changed. Choose a new file if these are new listings:</p>{plan.notFound.map((p) => <p key={p.id} className="break-all font-mono text-xs">{p.sku}</p>)}</div>
      )}
    </div>
  );
}
