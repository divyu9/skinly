/**
 * Meesho's files, read and written in the browser:
 *   label PDFs         → AWB + SKU lines (nothing about the customer is kept)
 *   the returns report → AWB + SKU lines
 *   the stock sheet    → the same file back, with "YOUR STOCK COUNT" filled
 * pdfjs and fflate are loaded only when a file is chosen.
 */
export type LabelLine = { sku: string; qty: number; orderNo: string };
export type Label = { awb: string; lines: LabelLine[]; page: string };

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
  return { awb, lines, page };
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

/** Meesho › Returns report: finds the AWB, SKU, quantity and order columns by their headings. */
export async function readReturnsCsv(file: File): Promise<Label[]> {
  const rows = csvRows((await file.text()).replace(/^﻿/, ""));
  const h = rows.findIndex((r) => r.some((c) => /awb/i.test(c)) && r.some((c) => /sku/i.test(c)));
  if (h < 0) throw new Error("No AWB and SKU columns in this file. Download the Returns report as CSV from Meesho.");
  const col = (...res: RegExp[]) => { for (const re of res) { const i = rows[h].findIndex((c) => re.test(c.trim())); if (i >= 0) return i; } return -1; };
  const iAwb = col(/return.*awb/i, /awb/i), iSku = col(/^sku/i, /sku/i), iQty = col(/qty|quantity/i), iOrder = col(/sub.?order/i, /order.*(no|num|id)/i);
  const by = new Map<string, Label>();
  for (const r of rows.slice(h + 1)) {
    const awb = (r[iAwb] || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), sku = squash(r[iSku] || "");
    if (awb.length < 8 || !sku) continue;
    const l = by.get(awb) || { awb, lines: [], page: file.name };
    l.lines.push({ sku, qty: Math.max(1, Number(iQty >= 0 ? r[iQty] : 1) || 1), orderNo: iOrder >= 0 ? (r[iOrder] || "").replace(/[^A-Za-z0-9_-]/g, "") : "" });
    by.set(awb, l);
  }
  return [...by.values()];
}

// ── The stock sheet ─────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");
/** Same rule as functions/src/meesho.ts parseSku. */
export function parseSku(sku: string): { design: string; device: string } | null {
  const m = /^(?:(?:GS\d?|SK)-)?([A-Z]{1,2}-\d{1,4})-(.+)$/i.exec(sku.trim());
  return m ? { design: m[1].toUpperCase(), device: m[2] } : null;
}
/** "R-09" and "R-9" are one code. */
const codeKey = (c: string) => c.toUpperCase().replace(/^([A-Z]+)-?0*(\d+)$/, "$1-$2");
/** The design a listing is made from, MacBook lids (GSMB-R-73-…) included. Anchored, so Galaxy "M-16" is never design M-16. */
const rowDesign = (sku: string) => { const m = /^(?:[A-Z]{2,4}\d?-)?([A-Z]{1,2})-?0*(\d+)(?:-|$)/i.exec(sku); return m ? `${m[1].toUpperCase()}-${m[2]}` : ""; };
const pieceKey = (sku: string) => { const p = parseSku(sku); return p ? `${codeKey(p.design)}|${norm(p.device)}` : norm(sku); };

export type SheetRow = {
  r: number; sku: string; stock: number; design: string;
  /** `stock` is worked out since the file was downloaded, not read from it. */
  est?: boolean;
};
export type Sheet = { name: string; files: Record<string, Uint8Array>; path: string; xml: string; rows: SheetRow[] };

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
      rows.push({ r, sku, stock: Math.max(0, Number(c.J) || 0), design: rowDesign(sku) });
    }
    if (heads && rows.length) return { name: file.name, files, path, xml, rows };
  }
  throw new Error("This is not Meesho's inventory file: its Style ID and stock columns are missing.");
}

/** Phone skins only: a MacBook lid takes far more of a roll than "some left" means. Nord CE 5G listings stay off. */
const canRefill = (sku: string) => !!parseSku(sku) && !/Nord-CE-5G$/i.test(sku);

/**
 * Each phone of a design is its own Meesho listing with "1 in stock", all cut
 * from one pile. When a phone sells its 1, the pile may still hold sheets, so
 * the listing can go back to 1.
 *
 * A design whose listings are nearly all 0 was taken off Meesho on purpose: it
 * must not come back because the website's count is wrong. It is reported in
 * `offMeesho` instead. (15 Dec 2026: designs on sale had 0 or 1 such listings
 * of 51 to 450; finished ones had every listing at 0, L-354 all but one.)
 */
export function compareStock(sheet: Sheet, has: (design: string) => boolean) {
  const count = new Map<string, { listings: number; live: number }>();
  for (const row of sheet.rows) {
    if (!row.design || !canRefill(row.sku)) continue;
    const c = count.get(row.design) || { listings: 0, live: 0 };
    c.listings++; if (row.stock > 0) c.live++;
    count.set(row.design, c);
  }
  const refill = new Set<string>(), offMeesho: string[] = [];
  for (const [design, c] of count) {
    if (!has(design)) continue;
    if (c.live * 2 >= c.listings) refill.add(design); else offMeesho.push(design);
  }
  return { count, refill, offMeesho: offMeesho.sort() };
}

export type SheetPiece = { id: string; sku: string; want: boolean; delta: number };
export type Plan = {
  changes: Map<number, { row: SheetRow; to: number }>;
  /** Pieces this sheet settles, and whether Meesho's count then holds them. */
  settled: Array<{ id: string; onMeesho: boolean }>;
  notFound: SheetPiece[];
  added: number; removed: number; zeroed: number; restocked: number; refilled: number;
};

/**
 * What to write in "YOUR STOCK COUNT" (it replaces Meesho's number, so it is
 * worked out from the file's own current count):
 *   a piece back from a return   current + 1
 *   one sold on Clearance        current − 1
 *   a finished design            0, plus any ready pieces of that exact SKU
 *   a restocked design           the number typed, plus its ready pieces
 *   a phone that sold its 1      1 again, while the website has the design (`refill`)
 */
export function planSheet(sheet: Sheet, pieces: SheetPiece[], zero: string[], set: Array<{ code: string; qty: number }>, refill: Set<string> = new Set()): Plan {
  const exact = new Map<string, SheetRow>(), loose = new Map<string, SheetRow>();
  for (const row of sheet.rows) {
    if (!exact.has(row.sku)) exact.set(row.sku, row);
    const k = pieceKey(row.sku);
    if (!loose.has(k)) loose.set(k, row);
  }
  const plan: Plan = { changes: new Map(), settled: [], notFound: [], added: 0, removed: 0, zeroed: 0, restocked: 0, refilled: 0 };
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
    }
  }
  const zeros = new Set(zero.map(codeKey)), sets = new Map(set.map((s) => [codeKey(s.code), s.qty]));
  for (const row of sheet.rows) {
    const keep = ready.get(row.r) || 0;
    let to: number | null = null;
    if (row.design && zeros.has(row.design)) to = keep;
    // Nord CE 5G listings carry the wrong photo (Nov 2026): they are never restocked.
    else if (row.design && sets.has(row.design) && !/Nord-CE-5G$/i.test(row.sku)) to = sets.get(row.design)! + keep;
    else if (delta.get(row.r)) to = Math.max(0, row.stock + delta.get(row.r)!);
    else if (row.stock === 0 && refill.has(row.design) && canRefill(row.sku)) to = 1;
    // A worked-out count may be off by one, so its number is written even when it looks the same.
    if (to === null || (to === row.stock && !row.est)) continue;
    if (row.design && zeros.has(row.design)) plan.zeroed++;
    else if (row.design && sets.has(row.design)) plan.restocked++;
    else if (row.stock === 0 && !delta.get(row.r)) plan.refilled++;
    plan.changes.set(row.r, { row, to });
  }
  return plan;
}

export type Known = Record<string, { stock: number; at: number }>;
/**
 * The saved file brought up to now: a listing's count is what the last sheet
 * uploaded set it to, else what the file says, less what has sold since.
 */
export function bringUpToDate(sheet: Sheet, fileAt: number, known: Known, sales: Array<{ sku: string; qty: number; at: number }>): Sheet {
  const sold = new Map<string, Array<{ qty: number; at: number }>>();
  for (const s of sales) { const k = pieceKey(s.sku); sold.set(k, [...(sold.get(k) || []), s]); }
  return {
    ...sheet,
    rows: sheet.rows.map((row) => {
      const k = known[row.sku];
      const at = k ? k.at : fileAt;
      const gone = sold.size ? (sold.get(pieceKey(row.sku)) || []).filter((s) => s.at > at).reduce((n, s) => n + s.qty, 0) : 0;
      return k || gone ? { ...row, stock: Math.max(0, (k ? k.stock : row.stock) - gone), est: true } : row;
    }),
  };
}

/** The same file, with only column K changed: the plan's numbers in, anything typed there before out. */
export async function writeStockSheet(sheet: Sheet, plan: Plan): Promise<Blob> {
  const { zipSync, strToU8 } = await import("fflate");
  const xml = sheet.xml.replace(ROW, (rowXml) => {
    const r = Number(/\br="(\d+)"/.exec(rowXml)?.[1]);
    if (!(r >= 3)) return rowXml;
    const change = plan.changes.get(r);
    const kCell = new RegExp(`<c\\b([^>]*?\\br="K${r}"[^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
    const old = kCell.exec(rowXml);
    const style = old ? (/\bs="\d+"/.exec(old[1])?.[0] || "") : "";
    const cell = change ? `<c r="K${r}"${style ? ` ${style}` : ""}><v>${change.to}</v></c>` : style ? `<c r="K${r}" ${style}/>` : "";
    if (old) return rowXml.replace(kCell, () => cell);
    return change ? rowXml.replace(/<\/row>$/, () => `${cell}</row>`) : rowXml;
  });
  const out = zipSync({ ...sheet.files, [sheet.path]: strToU8(xml) }, { level: 6 });
  return new Blob([out as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
