/**
 * Meesho's files, read and written in the browser:
 *   label PDFs         → AWB + SKU lines (nothing about the customer is kept)
 *   the returns report → AWB + SKU lines
 *   the stock sheet    → the same file back, with "YOUR STOCK COUNT" filled
 * pdfjs and fflate are loaded only when a file is chosen.
 */
export type LabelLine = { sku: string; qty: number; orderNo: string };
/** What Meesho's returns list says about a parcel coming back. */
export type Ret = { state: "delivered" | "transit" | ""; type: "customer" | "rto" | ""; reason: string; on: string };
export type Label = { awb: string; lines: LabelLine[]; page: string; title?: string; ret?: Ret; sale?: Sale };
/** What the invoice half of a label says about the sale: the day, the total and how it is paid. Nothing about the buyer. */
export type Sale = { on: string; amount: number; pay: "cod" | "prepaid" | ""; courier: string };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
type Bit = { x: number; y: number; h: number; s: string };

/** One label: the AWB is printed under its barcode, the SKUs in the "Product Details" table. */
export function readLabel(bits: Bit[], page: string): Label {
  const at = (re: RegExp, after = -1) => bits.filter((b) => re.test(b.s) && b.y > after).sort((a, b) => a.y - b.y)[0];
  const title = at(/^Product Details$/i);
  const top = title?.y ?? -1;
  const hSku = title && at(/^SKU\b/i, top), hSize = title && at(/^Size$/i, top), hQty = title && at(/^Qty$/i, top);
  // The order number's heading is last; "SKU Size" can come as one run, so each is optional.
  const end = (title && at(/TAX INVOICE/i, top)?.y) ?? Infinity;
  const lines: LabelLine[] = [];
  if (title && hSku) {
    const rows = bits.filter((b) => b.y > hSku.y + 2 && b.y < end);
    const orders = rows.filter((b) => /\d{12,}(_\d+)?$/.test(b.s)).sort((a, b) => a.y - b.y);
    const skuRight = hSize ? hSize.x - 2 : hQty ? hQty.x - 60 : 200;
    const parts = orders.map(() => [] as Bit[]);
    for (const b of rows) {
      if (b.x >= skuRight || !orders.length) continue;
      let best = 0;
      orders.forEach((o, i) => { if (Math.abs(o.y - b.y) < Math.abs(orders[best].y - b.y)) best = i; });
      parts[best].push(b);
    }
    orders.forEach((o, i) => {
      const raw = parts[i].sort((a, b) => a.y - b.y || a.x - b.x).map((b) => b.s).join("");
      // "…-Fusion Free Size": size and SKU share one run when the SKU is long.
      const sku = squash(raw.replace(/\s*Free Size\s*$/i, ""));
      const qty = hQty && rows.find((b) => Math.abs(b.y - o.y) < 4 && Math.abs(b.x - hQty.x) < 25 && /^\d{1,3}$/.test(b.s));
      if (sku) lines.push({ sku, qty: qty ? Number(qty.s) : 1, orderNo: /\d{12,}(_\d+)?$/.exec(o.s)![0] });
    });
  }
  // The AWB: the largest long code above the table (never the address: phones and PIN codes are shorter).
  const awb = bits.filter((b) => (title ? b.y < top : true))
    .map((b) => ({ ...b, s: b.s.replace(/\s+/g, "") }))
    .filter((b) => /^[A-Z0-9]{10,22}$/.test(b.s) && (b.s.match(/\d/g) || []).length >= 8)
    .filter((b) => !/^[6-9]\d{9}$/.test(b.s))
    .sort((a, b) => b.h - a.h)[0]?.s || "";
  // The product's name on the invoice: a hint when the SKU is only a number.
  const desc = title && at(/^Description$/i, end), other = desc && at(/^Other Charges$/i, desc.y);
  const name = desc ? squash(bits.filter((b) => b.y > desc.y + 4 && b.y < (other?.y ?? desc.y + 60) - 4 && b.x < desc.x + 60 && !/^\d{6}$/.test(b.s))
    .sort((a, b) => a.y - b.y || a.x - b.x).map((b) => b.s).join(" ")).replace(/\s*-\s*Free Size$/i, "") : "";
  // "Order Date" is a small column heading with the day under it.
  const hDate = title && at(/^Order Date$/i, top);
  const day = hDate && bits.filter((b) => b.y > hDate.y && b.y < hDate.y + 25 && Math.abs(b.x - hDate.x) < 25).map((b) => /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(b.s)).find(Boolean);
  const tot = desc && bits.filter((b) => /^Total$/i.test(b.s) && b.y > desc.y + 10).sort((a, b) => a.y - b.y)[0];
  const sum = tot && bits.filter((b) => Math.abs(b.y - tot.y) < 5 && /^Rs\.?\s*[\d,]+(\.\d+)?$/i.test(b.s)).sort((a, b) => b.x - a.x)[0];
  const head = bits.filter((b) => title && b.y < top);
  const sale: Sale = {
    on: day ? `${day[3]}-${day[2]}-${day[1]}` : "", amount: sum ? Number(sum.s.replace(/^Rs\.?|[,\s]/gi, "")) || 0 : 0,
    pay: head.some((b) => /^COD\b/.test(b.s)) ? "cod" : "prepaid",
    courier: head.map((b) => /^(Valmo|Delhivery|Shadowfax|Xpress\s?bees|Ecom Express|Ekart)/i.exec(b.s)?.[1]).find(Boolean) || "",
  };
  return { awb, lines, page, title: name, sale };
}

export async function readLabelPdf(file: File): Promise<Label[]> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const pdf = await task.promise;
  const out: Label[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const { height } = page.getViewport({ scale: 1 });
    const bits: Bit[] = ((await page.getTextContent()).items as any[])
      .filter((i) => typeof i.str === "string" && i.str.trim())
      .map((i) => ({ x: i.transform[4], y: height - i.transform[5], h: Math.hypot(i.transform[2], i.transform[3]), s: i.str.trim() }));
    out.push(readLabel(bits, `${file.name} · page ${n}`));
  }
  await task.destroy();
  return out;
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export type MeeshoOrder = { orderNo: string; sku: string; on: string; status: string; qty: number; amount: number };
/** Meesho › Orders › download: every order with its status. The buyer's state is in it too, and is left behind. */
export async function readOrdersCsv(file: File): Promise<MeeshoOrder[]> {
  const rows = csvRows((await file.text()).replace(/^\uFEFF/, ""));
  const h = rows.findIndex((r) => r.some((c) => /sub.?order/i.test(c)) && r.some((c) => /^sku$/i.test(c.trim())) && r.some((c) => /order date/i.test(c)));
  if (h < 0) throw new Error(`${file.name} is not Meesho's orders file: it has no sub order number, SKU and order date columns.`);
  const col = (re: RegExp) => rows[h].findIndex((c) => re.test(c.trim()));
  const iNo = col(/sub.?order/i), iSku = col(/^sku$/i), iOn = col(/order date/i), iSt = col(/credit entry|status/i), iQ = col(/quantity|qty/i), iA = col(/discounted price/i);
  return rows.slice(h + 1).filter((r) => r[iNo] && r[iSku]).map((r) => ({
    orderNo: r[iNo].trim(), sku: squash(r[iSku]), on: (r[iOn] || "").trim().slice(0, 10), status: (r[iSt] || "").trim(), qty: Number(r[iQ]) || 1, amount: Number(r[iA]) || 0,
  }));
}

/** Meesho › Returns report: finds the AWB, SKU, quantity and order columns by their headings. */
export async function readReturnsCsv(file: File): Promise<Label[]> {
  const rows = csvRows((await file.text()).replace(/^﻿/, ""));
  const h = rows.findIndex((r) => r.some((c) => /awb/i.test(c)) && r.some((c) => /sku/i.test(c)));
  if (h < 0) throw new Error(rows.some((r) => r.some((c) => /sub.?order/i.test(c))) ? "This is Meesho's orders file. Add it in Insights." : "No AWB and SKU columns in this file. Download the Returns report as CSV from Meesho.");
  const col = (...res: RegExp[]) => { for (const re of res) { const i = rows[h].findIndex((c) => re.test(c.trim())); if (i >= 0) return i; } return -1; };
  const iAwb = col(/return.*awb/i, /awb/i), iSku = col(/^sku/i, /sku/i), iQty = col(/qty|quantity/i), iOrder = col(/sub.?order/i, /order.*(no|num|id)/i);
  const iState = col(/^status$/i, /return.?status/i), iType = col(/return.?type/i, /^type$/i), iWhy = col(/return.?reason$/i, /reason/i);
  const iDone = col(/delivered.*(on|date)/i), iDue = col(/expected/i);
  const at = (r: string[], i: number) => (i >= 0 ? squash(r[i] || "") : "");
  const by = new Map<string, Label>();
  for (const r of rows.slice(h + 1)) {
    const awb = (r[iAwb] || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), sku = squash(r[iSku] || "");
    if (awb.length < 8 || !sku) continue;
    const done = at(r, iDone), state = at(r, iState), type = at(r, iType);
    const delivered = /deliver/i.test(state) && !/out for|undeliver/i.test(state) || (!state && !!done);
    const l: Label = by.get(awb) || {
      awb, lines: [], page: file.name,
      ret: { state: delivered ? "delivered" : /transit|out for|pick/i.test(state) || at(r, iDue) ? "transit" : "", type: /customer/i.test(type) ? "customer" : /rto|courier/i.test(type) ? "rto" : "", reason: at(r, iWhy).replace(/^n\/?a$/i, ""), on: delivered ? done : at(r, iDue) },
    };
    l.lines.push({ sku, qty: Math.max(1, Number(iQty >= 0 ? r[iQty] : 1) || 1), orderNo: iOrder >= 0 ? (r[iOrder] || "").replace(/[^A-Za-z0-9_-]/g, "") : "" });
    by.set(awb, l);
  }
  return [...by.values()];
}

// ── The stock sheet ─────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");
/** What a SKU that is only a number stands for: { "878607436": ["M-96", "Realme C65"] }, from functions/src/meesho.ts. */
export type Links = Record<string, [design: string, device: string]>;
let links: Links = {};
export const setLinks = (l: Links) => { links = l; };
export const isNumber = (sku: string) => /^\d{5,}$/.test(sku.trim());
export const isLinked = (sku: string) => !isNumber(sku) || !!links[sku.trim()];

/** Same rule as functions/src/meesho.ts parseSku. */
export function parseSku(sku: string): { design: string; device: string } | null {
  const l = links[sku.trim()];
  if (l) return l[0] === "-" ? null : { design: l[0], device: l[1] || "?" };
  const m = /^(?:(?:GS\d?|SK)-)?([A-Z]{1,2}-\d{1,4})-(.+)$/i.exec(sku.trim());
  return m ? { design: m[1].toUpperCase(), device: m[2] } : null;
}
/** "R-09" and "R-9" are one code. */
const codeKey = (c: string) => c.toUpperCase().replace(/^([A-Z]+)-?0*(\d+)$/, "$1-$2");
/** The design a listing is made from, MacBook lids (GSMB-R-73-…) included. Anchored, so Galaxy "M-16" is never design M-16. */
export const rowDesign = (sku: string) => { if (isNumber(sku)) return codeKey(parseSku(sku)?.design || ""); const m = /^(?:[A-Z]{2,4}\d?-)?([A-Z]{1,2})-?0*(\d+)(?:-|$)/i.exec(sku); return m ? `${m[1].toUpperCase()}-${m[2]}` : ""; };
export const pieceKey = (sku: string) => { const p = parseSku(sku); return p && p.device !== "?" ? `${codeKey(p.design)}|${norm(p.device)}` : norm(sku); };

export type SheetRow = {
  /** When a sheet uploaded later set this count (absent: the file's own). */
  at?: number;
  r: number; sku: string; stock: number; design: string; name: string;
  /** `stock` is worked out since the file was downloaded, not read from it. */
  est?: boolean;
};
export type Sheet = { name: string; files: Record<string, Uint8Array>; path: string; xml: string; rows: SheetRow[]; /** The file's date, once brought up to now. */ at?: number };

const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
const textOf = (xml: string) => unescapeXml([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
const ROW = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
const CELL = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

/** Opens Meesho's inventory file. Only the sheet's XML is touched later, so the file stays Meesho's own. */
export async function readStockSheet(file: File): Promise<Sheet> {
  const { unzipSync, strFromU8 } = await import("fflate");
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(new Uint8Array(await file.arrayBuffer())); } catch { throw new Error("This is not an .xlsx file. Download the inventory file from Meesho again."); }
  const shared = files["xl/sharedStrings.xml"]
    ? [...strFromU8(files["xl/sharedStrings.xml"]).matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => textOf(m[1] || "")) : [];
  const value = (attrs: string, body: string) => {
    const t = /\bt="(\w+)"/.exec(attrs)?.[1];
    if (t === "inlineStr") return textOf(body);
    const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
    return t === "s" ? shared[Number(v)] ?? "" : unescapeXml(v);
  };
  for (const path of Object.keys(files).filter((p) => /^xl\/worksheets\/[^/]+\.xml$/.test(p))) {
    const xml = strFromU8(files[path]);
    const rows: SheetRow[] = [];
    let heads: string[] | null = null;
    for (const m of xml.matchAll(ROW)) {
      const r = Number(/\br="(\d+)"/.exec(m[0])?.[1]);
      const c: Record<string, string> = {};
      for (const x of m[0].matchAll(CELL)) { const ref = /\br="([A-Z]+)\d+"/.exec(x[1])?.[1]; if (ref) c[ref] = value(x[1], x[2] || ""); }
      if (!heads) {
        heads = [c.F || "", c.J || "", c.K || ""];
        if (!/style id/i.test(heads[0]) || !/system stock/i.test(heads[1]) || !/your stock/i.test(heads[2])) { heads = null; break; }
        continue;
      }
      const sku = (c.F || "").trim();
      // Row 2 explains the columns ("Product ID/Style ID").
      if (r < 3 || !sku) continue;
      rows.push({ r, sku, stock: Math.max(0, Number(c.J) || 0), design: rowDesign(sku), name: (c.D || "").trim() });
    }
    if (heads && rows.length) return { name: file.name, files, path, xml, rows };
  }
  throw new Error("This is not Meesho's inventory file: its Style ID and stock columns are missing.");
}

/** "Mobile Back Skin for C65 – Multi Colour Wooden Wall Phone Skin" → design name and phone. */
export function readName(name: string): { title: string; device: string } {
  const m = /^(3D\s+)?Mobile Back Skin(?:\s+for\s+(.+?))?\s+[–-]\s+(.+?)(?:\s+Phone Skin)?$/i.exec(name.trim());
  return m ? { title: `${m[1] ? "3D " : ""}${m[3]}`.trim(), device: (m[2] || "").trim() } : { title: name.trim(), device: "" };
}
/** What buyers read on Meesho for a design: its product names, without the phone. The commonest comes first. */
export function meeshoNames(sheet: Pick<Sheet, "rows">): Map<string, string> {
  const seen = new Map<string, Map<string, number>>();
  for (const row of sheet.rows) {
    if (!row.design || !row.name) continue;
    const t = readName(row.name).title.replace(/\s+(Lid\s+)?(Back\s+)?Skin\s+(for|Compatible with)\s.*$/i, "").replace(/^3D\s+/i, "");
    const m = seen.get(row.design) || new Map<string, number>();
    m.set(t, (m.get(t) || 0) + 1);
    seen.set(row.design, m);
  }
  return new Map([...seen].map(([d, m]) => [d, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
}
/** The phone or laptop of one listing, for a list under its design. */
export function listingDevice(row: SheetRow): string {
  const p = parseSku(row.sku);
  if (p && p.device !== "?") return p.device.replace(/-/g, " ").replace(/^(\S+(?: Plus)?) \1 /i, "$1 ");
  return /Compatible with\s+(.+?)(?:\s+-\s+(?:Matte|3D.*))?$/i.exec(row.name)?.[1] || readName(row.name).device || row.name || row.sku;
}
export type Unknown = { title: string; skus: Array<{ sku: string; device: string }> };

/**
 * Listings whose SKU is only a number, linked from the file itself: the same
 * product name is on listings whose SKU does say the design, and "for C65" is
 * on listings whose SKU says the brand too. What no name settles is returned
 * to be asked, one question per product name.
 */
export function linkByName(sheet: Sheet): { found: Links; ask: Unknown[] } {
  const designs = new Map<string, Set<string>>(), devices = new Map<string, Map<string, string>>();
  const numbers: Array<{ sku: string; title: string; device: string }> = [];
  for (const row of sheet.rows) {
    const n = readName(row.name);
    if (isNumber(row.sku) && !links[row.sku]) { numbers.push({ sku: row.sku, ...n }); continue; }
    const p = parseSku(row.sku);
    if (!p || !n.title) continue;
    const t = n.title.toLowerCase();
    designs.set(t, (designs.get(t) || new Set()).add(p.design));
    if (n.device && p.device !== "?") {
      const d = n.device.toLowerCase();
      devices.set(d, (devices.get(d) || new Map()).set(norm(p.device), p.device.replace(/-/g, " ")));
    }
  }
  const phone = (d: string) => {
    const all = [...(devices.get(d.toLowerCase()) || new Map<string, string>()).entries()];
    // "C65" and "Realme C65" are one phone, said with and without its brand.
    const full = all.filter(([k]) => !all.some(([o]) => o !== k && o.endsWith(k)));
    return full.length === 1 ? full[0][1] : d;
  };
  const found: Links = {}, ask = new Map<string, Unknown>();
  for (const n of numbers) {
    const hit = designs.get(n.title.toLowerCase());
    if (hit?.size === 1) found[n.sku] = [[...hit][0], phone(n.device)];
    else ask.set(n.title, { title: n.title, skus: [...(ask.get(n.title)?.skus || []), { sku: n.sku, device: phone(n.device) }] });
  }
  return { found, ask: [...ask.values()] };
}

/** Phone skins only: a MacBook lid takes far more of a roll than "some left" means. Nord CE 5G listings stay off. */
const canRefill = (sku: string) => !!parseSku(sku) && !/Nord-CE-5G$/i.test(sku);

/**
 * Each phone of a design is its own Meesho listing with "1 in stock", all cut
 * from one pile. When a phone sells its 1, the pile may still hold sheets, so
 * the listing can go back to 1.
 *
 * A design with many listings at 0 was taken off Meesho on purpose: it must
 * not come back because the website's count is wrong. It is reported in
 * `offMeesho` instead. (Real file, 15 Dec 2026: designs on sale had 1 or 2
 * listings at 0, of 51 to 738. Finished ones had all at 0, except M-16, M-62
 * and M-76 at exactly half: their number-only SKUs had been missed.)
 */
const MOSTLY_LIVE = 0.8;
export function compareStock(sheet: Sheet, shelf: (design: string) => { has: boolean; backAt: number } | undefined) {
  const count = new Map<string, { listings: number; live: number }>();
  // When Meesho's count of a design was last known: a sheet uploaded since, else the file itself.
  const asOf = new Map<string, number>();
  for (const row of sheet.rows) {
    if (!row.design || !canRefill(row.sku)) continue;
    const c = count.get(row.design) || { listings: 0, live: 0 };
    c.listings++; if (row.stock > 0) c.live++;
    asOf.set(row.design, Math.max(asOf.get(row.design) || 0, row.at || sheet.at || 0));
    count.set(row.design, c);
  }
  const refill = new Set<string>(), offMeesho: string[] = [];
  for (const [design, c] of count) {
    const d = shelf(design);
    if (!d?.has) continue;
    // At 0 on Meesho and restocked here after that: back on sale. Without the restock it may be off on purpose.
    if (c.live >= c.listings * MOSTLY_LIVE || d.backAt > (asOf.get(design) || 0)) refill.add(design); else offMeesho.push(design);
  }
  return { count, refill, offMeesho: offMeesho.sort() };
}

export type SheetPiece = { id: string; sku: string; want: boolean; delta: number };
/** Why a listing is in the sheet, one entry per listing (per piece for returns and sales). */
export type Why = "added" | "removed" | "zeroed" | "refilled" | "lowered" | "restocked";
export type PlanItem = { row: SheetRow; to: number };
export type Plan = {
  items: Record<Why, PlanItem[]>;
  changes: Map<number, { row: SheetRow; to: number }>;
  /** Pieces this sheet settles, and whether Meesho's count then holds them. */
  settled: Array<{ id: string; onMeesho: boolean }>;
  notFound: SheetPiece[];
  added: number; removed: number; zeroed: number; restocked: number; refilled: number; lowered: number;
  /** Written with the number it already has, as far as is known: a sale there was only worked out from a label. */
  same: number;
};

/**
 * What every phone of a design shows on Meesho. A phone that sells its only
 * piece goes to 0 and off sale until the next sheet, and the next order often
 * comes for that same phone (owner, 19 Dec 2026), so each shows `each` (2).
 * Once no more than that many skins are left to cut, every phone comes down to
 * 1: one phone's orders alone can then never ask for more than there is.
 */
export type Level = { each: number; low: boolean };
export const levelFor = (skinsLeft: number, each: number): Level => (skinsLeft > each ? { each, low: false } : { each: 1, low: true });

/**
 * What to write in "YOUR STOCK COUNT" (it replaces Meesho's number, so it is
 * worked out from the file's own current count):
 *   a piece back from a return   current + 1, but not past ready pieces + 1 (it may have been added by hand)
 *   one sold on Clearance        current − 1
 *   a finished design            0, plus any ready pieces of that exact SKU
 *   a restocked design           the number typed, plus its ready pieces
 *   any phone of a design on sale (`refill`): up to its `level`; down to 1 (plus ready pieces) when few skins are left
 */
export function planSheet(sheet: Sheet, pieces: SheetPiece[], zero: string[], set: Array<{ code: string; qty: number }>, refill: Set<string> = new Set(), level: (design: string) => Level = () => ({ each: 1, low: false })): Plan {
  const exact = new Map<string, SheetRow>(), loose = new Map<string, SheetRow>();
  for (const row of sheet.rows) {
    if (!exact.has(row.sku)) exact.set(row.sku, row);
    const k = pieceKey(row.sku);
    if (!loose.has(k)) loose.set(k, row);
  }
  const plan: Plan = { items: { added: [], removed: [], zeroed: [], refilled: [], lowered: [], restocked: [] }, changes: new Map(), settled: [], notFound: [], added: 0, removed: 0, zeroed: 0, restocked: 0, refilled: 0, lowered: 0, same: 0 };
  const moved: Array<{ why: "added" | "removed"; row: SheetRow }> = [];
  const delta = new Map<number, number>(), ready = new Map<number, number>();
  for (const p of pieces) {
    if (!p.want && !p.delta) continue;
    const row = exact.get(p.sku) || loose.get(pieceKey(p.sku));
    if (!row) { if (p.delta) plan.notFound.push(p); continue; }
    if (p.want) ready.set(row.r, (ready.get(row.r) || 0) + 1);
    if (p.delta) {
      delta.set(row.r, (delta.get(row.r) || 0) + p.delta);
      plan.settled.push({ id: p.id, onMeesho: p.want });
      if (p.delta > 0) plan.added++; else plan.removed++;
      moved.push({ why: p.delta > 0 ? "added" : "removed", row });
    }
  }
  const zeros = new Set(zero.map(codeKey)), sets = new Map(set.map((s) => [codeKey(s.code), s.qty]));
  for (const row of sheet.rows) {
    const keep = ready.get(row.r) || 0;
    let to: number | null = null;
    if (row.design && zeros.has(row.design)) to = keep;
    // Nord CE 5G listings carry the wrong photo (Nov 2026): they are never restocked.
    else if (row.design && sets.has(row.design) && !/Nord-CE-5G$/i.test(row.sku)) to = sets.get(row.design)! + keep;
    else {
    if (delta.get(row.r)) {
      to = Math.max(0, row.stock + delta.get(row.r)!);
      // A cut skin's listing never goes past its ready pieces + 1 from the shelf, unless it was higher already:
      // the admin may have added the same return on Meesho by hand before it was scanned here.
      if (parseSku(row.sku)) to = Math.min(to, Math.max(row.stock, keep + 1));
    }
    if (refill.has(row.design) && canRefill(row.sku)) {
      const l = level(row.design), now = to ?? row.stock;
      if (now < l.each) to = Math.max(l.each, keep);
      else if (l.low && now > l.each + keep) to = l.each + keep;
    }
    }
    // A worked-out count may be off by one, so its number is written even when it looks the same.
    if (to === null || (to === row.stock && !row.est)) continue;
    if (to === row.stock) plan.same++;
    const why: Why | null = to === row.stock ? null : row.design && zeros.has(row.design) ? "zeroed" : row.design && sets.has(row.design) ? "restocked" : delta.get(row.r) ? null : to > row.stock ? "refilled" : "lowered";
    if (why) { plan.items[why].push({ row, to }); if (why === "zeroed") plan.zeroed++; else if (why === "restocked") plan.restocked++; else if (why === "lowered") plan.lowered++; else plan.refilled++; }
    plan.changes.set(row.r, { row, to });
  }
  for (const m of moved) plan.items[m.why].push({ row: m.row, to: plan.changes.get(m.row.r)?.to ?? m.row.stock });
  return plan;
}

export type Known = Record<string, { stock: number; at: number }>;
/**
 * The saved file brought up to now: a listing's count is what the last sheet
 * uploaded set it to, else what the file says, less what has sold since.
 */
export function bringUpToDate(sheet: Sheet, fileAt: number, known: Known, sales: Array<{ sku: string; qty: number; at: number }>): Sheet {
  const sold = new Map<string, Array<{ qty: number; at: number }>>();
  // By the SKU itself: two listings can be the same design on the same phone, and only one of them sold.
  for (const s of sales) sold.set(s.sku, [...(sold.get(s.sku) || []), s]);
  return {
    ...sheet,
    at: fileAt,
    rows: sheet.rows.map((r0) => {
      const row = isNumber(r0.sku) ? { ...r0, design: rowDesign(r0.sku) } : r0;
      const k = known[row.sku];
      const at = k ? k.at : fileAt;
      const gone = sold.size ? (sold.get(row.sku) || []).filter((s) => s.at > at).reduce((n, s) => n + s.qty, 0) : 0;
      return k || gone ? { ...row, stock: Math.max(0, (k ? k.stock : row.stock) - gone), est: gone > 0, ...(k ? { at: k.at } : {}) } : row;
    }),
  };
}

/**
 * Meesho's own file with only the listings that change, their new count in
 * column K. Meesho takes a file with fewer rows and leaves the rest alone
 * (tried with 10 rows, 19 Dec 2026); all 23,867 took it 15 to 20 minutes.
 */
export async function writeStockSheet(sheet: Sheet, plan: Pick<Plan, "changes">): Promise<Blob> {
  const { zipSync, strToU8 } = await import("fflate");
  // A sheet that only settles pieces changes no number: one row as it was, so the file isn't empty.
  const only = plan.changes.size ? null : sheet.rows[0]?.r;
  let last = 2;
  const xml = sheet.xml.replace(ROW, (whole) => {
    const was = Number(/\br="(\d+)"/.exec(whole)?.[1]);
    if (!(was >= 3)) return whole;
    const change = plan.changes.get(was);
    if (!change && was !== only) return "";
    const r = ++last;
    const rowXml = whole.replace(/\br="([A-Z]*)\d+"/g, (_, col) => `r="${col}${r}"`);
    const kCell = new RegExp(`<c\\b([^>]*?\\br="K${r}"[^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
    const old = kCell.exec(rowXml);
    const style = old ? (/\bs="\d+"/.exec(old[1])?.[0] || "") : "";
    const cell = change ? `<c r="K${r}"${style ? ` ${style}` : ""}><v>${change.to}</v></c>` : style ? `<c r="K${r}" ${style}/>` : "";
    if (old) return rowXml.replace(kCell, () => cell);
    return change ? rowXml.replace(/<\/row>$/, () => `${cell}</row>`) : rowXml;
  }).replace(/(<(?:dimension|autoFilter) ref="[A-Z]+\d+:[A-Z]+)\d+"/g, (_, from) => `${from}${last}"`);
  const out = zipSync({ ...sheet.files, [sheet.path]: strToU8(xml) }, { level: 6 });
  return new Blob([out as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
