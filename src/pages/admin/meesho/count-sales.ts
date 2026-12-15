import type { Done, Known, Look } from "./scan-index.ts";
import type { DesignStock } from "./use-design-stock.ts";

const codeKey = (c: string) => c.toUpperCase().replace(/^([A-Z]+)-?0*(\d+)$/, "$1-$2");
const keyOf = (awb: string, orderNos: string[]) => (orderNos.length ? [...orderNos].sort()[0] : awb) || awb;
const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export type Tally = { key: string; title: string; sub: string; image: string; sold: number; back: number; customer: number; rto: number; fit: number };
export type Todo = { urgent: boolean; head: string; text: string };

/**
 * Sales come from labels (by the day they were ordered), returns from Meesho's
 * returns list and the scans. A return counts in the period it was sold in when
 * its label is here, else by the day it came back. Shares are only given from
 * five sales up: one return of one sale is not a 100% problem.
 */
export function countUp({ parcels, done }: { parcels: Known[]; done: Map<string, Done> }, days: number, shelf: Map<string, DesignStock>, now = Date.now()) {
  const from = dayOf(now - (days - 1) * 86400_000), today = dayOf(now);
  const soldOn = (p: Known) => p.sale?.on || dayOf(p.addedAt);
  const sales = parcels.filter((p) => !p.returnAwb);
  const soldDay = new Map<string, string>();
  for (const p of sales) soldDay.set(keyOf(p.awb, p.orderNos), soldOn(p));
  const inside = (day: string) => day >= from && day <= today;

  // One entry per order that came back, with what Meesho says of it.
  const back = new Map<string, { p: Known; type: string; reason: string; day: string }>();
  for (const p of parcels) {
    const key = keyOf(p.awb, p.orderNos), scanned = done.get(key);
    if (!p.ret?.state && !(scanned && !scanned.how)) continue;
    const had = back.get(key);
    if (had && !p.ret?.type) continue;
    const on = Date.parse(p.ret?.on || "");
    back.set(key, { p, type: p.ret?.type || "", reason: p.ret?.reason || "", day: soldDay.get(key) || (p.ret?.state === "delivered" && on ? dayOf(on) : dayOf(scanned?.at || p.addedAt)) });
  }

  const designs = new Map<string, Tally>(), phones = new Map<string, Tally>(), finishes = new Map<string, Tally>();
  const tally = (m: Map<string, Tally>, key: string, title: string, sub: string, image = "") => {
    let t = m.get(key);
    if (!t) { t = { key, title, sub, image, sold: 0, back: 0, customer: 0, rto: 0, fit: 0 }; m.set(key, t); }
    return t;
  };
  const each = (p: Known, f: (t: Tally, qty: number) => void) => p.lines.forEach((l, i) => {
    const k: Look | undefined = p.look?.[i];
    if (k?.design) f(tally(designs, codeKey(k.design), codeKey(k.design), k.name, k.image), l.qty);
    else f(tally(designs, l.sku, l.sku, k?.name || ""), l.qty);
    if (k?.model) f(tally(phones, `${k.brand} ${k.model}`.toLowerCase(), `${k.brand} ${k.model}`.replace(/^(\S+) \1 /i, "$1 "), ""), l.qty);
    if (k?.design && k.finish) f(tally(finishes, k.finish, k.finish === "3D" ? "3D textured" : k.finish, ""), l.qty);
  });

  const daily = new Map<string, number>();
  for (let i = 0; i < days; i++) daily.set(dayOf(now - (days - 1 - i) * 86400_000), 0);
  let sold = 0, amount = 0, orders = 0;
  const cod = { orders: 0, rto: 0 }, prepaid = { orders: 0, rto: 0 };
  for (const p of sales) {
    const day = soldOn(p);
    if (!inside(day)) continue;
    const qty = p.lines.reduce((n, l) => n + l.qty, 0);
    sold += qty; orders++; amount += p.sale?.amount || 0;
    daily.set(day, (daily.get(day) || 0) + qty);
    const pay = p.sale?.pay === "cod" ? cod : p.sale?.pay === "prepaid" ? prepaid : null;
    if (pay) { pay.orders++; if (back.get(keyOf(p.awb, p.orderNos))?.type === "rto") pay.rto++; }
    each(p, (t, n) => { t.sold += n; });
  }
  const reasons = new Map<string, number>();
  let customer = 0, rto = 0, came = 0;
  for (const [key, b] of back) {
    if (!inside(b.day)) continue;
    const qty = b.p.lines.reduce((n, l) => n + l.qty, 0), fit = /size|fit/i.test(b.reason);
    if (b.type === "customer") { customer += qty; if (b.reason) reasons.set(b.reason, (reasons.get(b.reason) || 0) + qty); } else if (b.type === "rto") rto += qty;
    if (soldDay.has(key)) came += qty;
    each(b.p, (t, n) => { t.back += n; if (b.type === "customer") t.customer += n; if (b.type === "rto") t.rto += n; if (fit) t.fit += n; });
  }

  const bySold = (m: Map<string, Tally>) => [...m.values()].filter((t) => t.sold).sort((a, b) => b.sold - a.sold || a.back - b.back);
  const byBack = (m: Map<string, Tally>) => [...m.values()].filter((t) => t.back).sort((a, b) => b.back - a.back || b.customer - a.customer);
  // The first day with a label: thirty days with one week of labels is a week of sales, not a slow month.
  const firstDay = [...daily].find(([, n]) => n > 0)?.[0] || today;
  const span = Math.max(1, Math.round((Date.parse(today) - Date.parse(firstDay)) / 86400_000) + 1);
  const best = bySold(designs), models = bySold(phones);

  const todo: Todo[] = [];
  const low = best.slice(0, 20).map((t) => ({ t, s: shelf.get(t.key) })).filter((x) => x.s && x.t.sold >= 3)
    // Sheets only: how many skins are left in a roll depends on the phone.
    .map((x) => ({ ...x, lasts: x.s!.unit === "sheets" ? x.s!.left / (x.t.sold / span) : x.s!.has ? Infinity : 0 })).filter((x) => x.lasts < 10).sort((a, b) => a.lasts - b.lasts);
  for (const { t, s, lasts } of low.slice(0, 6)) todo.push({ urgent: true, head: `Restock ${t.title} ${t.sub}.`, text: s!.has ? `${t.sold} sold in ${span} ${span === 1 ? "day" : "days"}, ${s!.left} ${s!.left === 1 ? "sheet" : "sheets"} left: about ${Math.max(1, Math.round(lasts))} ${Math.round(lasts) <= 1 ? "day" : "days"} of stock.` : `${t.sold} sold and it is finished, so it earns nothing now.` });
  for (const t of byBack(phones).filter((x) => x.fit >= 2).slice(0, 3)) todo.push({ urgent: true, head: `Check the cutting of ${t.title}.`, text: `${t.fit} customers sent it back for size or fit. Compare the template with the real phone.` });
  for (const t of best.filter((x) => x.sold >= 8 && x.customer / x.sold >= 0.2).slice(0, 3)) todo.push({ urgent: false, head: `Look at ${t.title} ${t.sub}.`, text: `Customers returned ${t.customer} of ${t.sold}. See if the photo on Meesho matches the real skin.` });
  if (models.length >= 5 && sold >= 20) {
    const five = models.slice(0, 5), share = five.reduce((n, t) => n + t.sold, 0) / sold;
    todo.push({ urgent: false, head: `List every design for ${five.slice(0, 3).map((t) => t.title).join(", ")}.`, text: `The top 5 phones bring ${Math.round(share * 100)}% of your orders. New designs should go live on these first.` });
  }
  if (best.length >= 3 && sold >= 20) todo.push({ urgent: false, head: `Put ads or offers behind ${best.filter((t) => shelf.get(t.key)?.has !== false && (t.sold < 5 || t.back / t.sold < 0.3)).slice(0, 3).map((t) => t.title).join(", ")}.`, text: "They sell most, are in stock and don't come back much." });
  if (cod.orders >= 10 && prepaid.orders >= 10 && cod.rto / cod.orders > 1.5 * (prepaid.rto / prepaid.orders) && cod.rto >= 3) todo.push({ urgent: false, head: "COD orders come back more.", text: `${Math.round((cod.rto / cod.orders) * 100)}% of COD against ${Math.round((prepaid.rto / prepaid.orders) * 100)}% of prepaid. A lower prepaid price on Meesho may pay for itself.` });

  return {
    sold, orders, amount, back: came, perDay: sold / span, cod, prepaid, customer, rto, todo,
    daily: [...daily].map(([day, n]) => ({ day: new Date(`${day}T00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }), sold: n })),
    designs: best, phones: models, finishes: bySold(finishes), backDesigns: byBack(designs), backPhones: byBack(phones),
    reasons: [...reasons].sort((a, b) => b[1] - a[1]),
  };
}
