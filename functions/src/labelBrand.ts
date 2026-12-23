import * as path from "path";
import * as fs from "fs";

/**
 * Our logo and the courier's on a Shipmozo label.
 *
 * Shipmozo hands back a plain PNG: no shop logo, no courier mark (owner,
 * 10 Nov 2026). This adds a white header band with the Skinly logo across the
 * top, and the courier's logo (Delhivery, Blue Dart, DTDC, Shadowfax: the ones Shipmozo
 * uses for us) in the right column's empty space above the "Courier:" line and
 * AWB barcode, and www.goskinly.com in a footer band. The barcode is found in the image itself, so a
 * different label size still works; when it cannot be found the courier logo
 * goes into the header instead. Anything going wrong returns the label as it
 * came: a plain label beats no label.
 */

const ASSETS = path.join(__dirname, "..", "assets");
const COURIERS: Array<[RegExp, string]> = [
  [/delhivery/i, "delhivery.png"],
  [/blue\s*dart/i, "bluedart.png"],
  [/dtdc/i, "dtdc.png"],
  // Shipmozo started sending our parcels with Shadowfax too (owner, 20 Nov 2026).
  [/shadow\s*fax/i, "shadowfax.png"],
];

function courierLogoFile(courierName: string): string | null {
  const hit = COURIERS.find(([re]) => re.test(courierName || ""));
  if (!hit) return null;
  const file = path.join(ASSETS, "couriers", hit[1]);
  return fs.existsSync(file) ? file : null;
}

/**
 * The barcodes in the right half, top to bottom, as runs of rows.
 * @returns the AWB barcode first, then the order id's
 */
function findBars(gray: Buffer, w: number, h: number) {
  const x0 = Math.floor(w * 0.5), x1 = w - Math.floor(w * 0.03);
  const dark = (x: number, y: number) => gray[y * w + x] < 110;
  const switches: number[] = [], ink: number[] = [];
  for (let y = 0; y < h; y++) {
    let s = 0, n = 0, prev = false;
    for (let x = x0; x < x1; x++) { const d = dark(x, y); if (d) n++; if (d !== prev) s++; prev = d; }
    switches.push(s); ink.push(n);
  }
  // Runs of barcode rows (many switches), at least 1.5% of the height tall.
  const minRun = Math.max(8, Math.round(h * 0.015));
  const bars: Array<[number, number]> = [];
  for (let y = 0; y < h; y++) {
    if (switches[y] < 30) continue;
    let e = y; while (e + 1 < h && switches[e + 1] >= 30) e++;
    if (e - y + 1 >= minRun) bars.push([y, e]);
    y = e;
  }
  return { x0, x1, dark, bars };
}

/**
 * The bottom of the order-id barcode's block in the right half (barcode plus
 * the "Reference ID" line under it), and how much white space follows it
 * before anything else is printed there. Rows are read as dark-pixel counts
 * and dark/light switches: a barcode row switches many times.
 */
function findSlot(gray: Buffer, w: number, h: number) {
  const { x0, x1, dark, bars } = findBars(gray, w, h);
  if (!bars.length) return null;
  // Above the first barcode (the AWB): its "Courier: …" text, and above that
  // the white space beside the address. The logo sits at the bottom of that
  // space, just over the courier text (owner, 10 Nov 2026).
  const first = bars[0];
  // The right column starts where the barcode does; ink is measured only from
  // there, so a long address line on the left does not fill the space.
  let edge = x1;
  for (let yy = first[0]; yy <= first[1]; yy++) for (let x = x0; x < edge; x++) if (dark(x, yy)) { edge = x; break; }
  const left = edge < x1 ? edge : x0;
  const colInk = (yy: number) => { let n = 0; for (let x = Math.max(x0, left - 4); x < x1; x++) if (dark(x, yy)) n++; return n; };
  const blank = (yy: number) => colInk(yy) === 0;
  const gap = Math.max(12, Math.round(h * 0.018));
  const lineGap = Math.max(6, Math.round(h * 0.012));  // white between lines of one wrapped text
  let y = first[0] - 1;
  while (y > 0 && blank(y)) y--;            // white between the courier text and the barcode
  // The courier text, however many lines it wraps to ("Delhivery Surface / 0.5Kg").
  for (;;) {
    while (y > 0 && !blank(y)) y--;
    let k = y; while (k > 0 && blank(k) && y - k < lineGap) k--;
    if (k > 0 && !blank(k) && y - k < lineGap) { y = k; continue; }
    break;
  }
  const bottom = y - gap;
  let topY = bottom; while (topY > 0 && blank(topY)) topY--;
  const room = bottom - topY - gap;
  if (room < h * 0.04) return null;
  const height = Math.min(room, Math.round(h * 0.07));
  return { top: bottom - height, room: height, left, width: x1 - left };
}

/**
 * Shadowfax's AWB barcode, and the number under it ("AWB: SF4768…"), are too
 * small for their pickup staff. The number went up 45% on 19 Dec 2026; the
 * owner had meant the barcode too: 50% larger, wider and taller (23 Dec 2026).
 * The bars are drawn again from their measured edges, not stretched, so they
 * stay solid black. Each grows as much as asked, or as much as fits before the
 * label's edge (with the white a scanner needs) or the next thing printed below.
 */
const AWB_BARS_SCALE = 1.5;
const AWB_SCALE = 1.45;
async function largerAwb(label: Buffer, w: number, h: number): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const gray = await sharp(label).greyscale().raw().toBuffer();
  const { x0, x1, bars } = findBars(gray, w, h);
  if (!bars.length) return label;
  // Lighter than the barcode's test: the letters' soft edges move with them.
  const ink = (x: number, y: number) => gray[y * w + x] < 225;
  const rowInk = (y: number) => { for (let x = x0; x < x1; x++) if (ink(x, y)) return true; return false; };
  const barTop = bars[0][0];
  let y = bars[0][1] + 1;
  while (y < h && rowInk(y)) y++;             // the barcode's own last rows
  const barHeight = y - barTop;
  while (y < h && !rowInk(y)) y++;
  const top = y;
  while (y < h && rowInk(y)) y++;
  const height = y - top;
  // One line of text, close under the barcode: anything else is not the AWB.
  if (height < h * 0.006 || height > h * 0.04 || top - bars[0][1] > h * 0.04) return label;
  let left = x1, right = x0;
  for (let yy = top; yy < y; yy++) for (let x = x0; x < x1; x++) if (ink(x, yy)) { if (x < left) left = x; if (x > right) right = x; }
  const width = right - left + 1;
  let below = y; while (below < h && !rowInk(below)) below++;
  const gap = top - (barTop + barHeight);
  const limit = below - Math.round(h * 0.01);

  // The bars as [start, end) columns; the same at a quarter, half and three quarters down, or they are left alone.
  const readBars = (yy: number) => {
    const out: Array<[number, number]> = [];
    for (let x = x0; x < w; x++) {
      if (gray[yy * w + x] >= 128) continue;
      const s = x; while (x < w && gray[yy * w + x] < 128) x++;
      out.push([s, x]);
    }
    return out;
  };
  const [q, runs, t] = [0.25, 0.5, 0.75].map((f) => readBars(barTop + Math.floor(barHeight * f)));
  const same = runs.length >= 20 && [q, t].every((o) => o.length === runs.length && o.every((r, i) => Math.abs(r[0] - runs[i][0]) <= 1 && Math.abs(r[1] - runs[i][1]) <= 1));
  let barsWide = 1, barsTall = 1, shift = 0;
  if (same) {
    const bx = runs[0][0], bw = runs[runs.length - 1][1] - bx;
    barsTall = Math.min(AWB_BARS_SCALE, (limit - barTop - gap - Math.round(height * AWB_SCALE)) / barHeight);
    // A long address pushes the column right: borrow the white on its left, if the rows are empty there.
    const edge = w - Math.round(w * 0.025), quiet = Math.round(w * 0.03);
    const need = Math.ceil(bx + bw * AWB_BARS_SCALE - edge);
    const colInk = (x: number) => { for (let yy = barTop; yy < barTop + barHeight * Math.max(1, barsTall); yy++) if (ink(x, yy)) return true; return false; };
    if (need > 0) { let free = 0; while (free < need + quiet && bx - free - 1 >= 0 && !colInk(bx - free - 1)) free++; shift = Math.max(0, Math.min(need, free - quiet)); }
    barsWide = Math.min(AWB_BARS_SCALE, (edge - bx + shift) / bw);
    if (barsWide < 1.05) barsWide = 1;
    if (barsTall < 1.05) barsTall = 1;
  }
  const newBarHeight = Math.round(barHeight * barsTall);
  const textTop = barTop + newBarHeight + gap;
  const scale = Math.max(1, Math.min(AWB_SCALE, (x1 - left) / width, (limit - textTop) / height));
  if (scale <= 1.05 && barsWide === 1 && barsTall === 1) return label;

  const text = await sharp(label).extract({ left, top, width, height })
    .resize({ width: Math.round(width * scale), height: Math.round(height * scale), fit: "fill", kernel: "lanczos3" }).png().toBuffer();
  const white = (l: number, tp: number, wd: number, ht: number) => ({ input: { create: { width: wd, height: ht, channels: 3 as const, background: "#ffffff" } }, left: l, top: tp });
  const layers: any[] = [white(left, top, width, height)];
  if (barsWide > 1 || barsTall > 1) {
    const bx = runs[0][0], bw = runs[runs.length - 1][1] - bx, nw = Math.round(bw * barsWide);
    const row = Buffer.alloc(nw, 255);
    // Code 128: 11 modules a character and 13 for the stop, 3 bars a character and 4 in the stop.
    // Edges go on whole modules, so the source's rounding is not enlarged too.
    const modules = Math.round((runs.length * 2 - 8) / 6) * 11 + 13, unit = bw / modules;
    const onGrid = (runs.length * 2 - 8) % 6 === 0 && runs.every(([s, e]) => [s, e].every((v) => Math.abs((v - bx) / unit - Math.round((v - bx) / unit)) < 0.4));
    const at = (v: number) => Math.round((onGrid ? Math.round((v - bx) / unit) * unit : v - bx) * barsWide);
    for (const [s, e] of runs) row.fill(0, at(s), at(e));
    layers.push(white(bx, barTop, bw, barHeight));
    layers.push({ input: Buffer.concat(Array.from({ length: newBarHeight }, () => row)), raw: { width: nw, height: newBarHeight, channels: 1 }, left: bx - shift, top: barTop });
  }
  layers.push({ input: text, left, top: textTop });
  return sharp(label).composite(layers).png().toBuffer();
}

export async function brandShipmozoLabel(dataUrl: string, courierName: string): Promise<string> {
  try {
    const sharp = (await import("sharp")).default;
    const src = Buffer.from(dataUrl.replace(/^data:image\/\w+;base64,/, ""), "base64");
    const base = sharp(src).flatten({ background: "#ffffff" });
    const meta = await base.metadata();
    const w = meta.width || 0, h = meta.height || 0;
    if (!w || !h) return dataUrl;
    const plain = await base.png().toBuffer();
    const label = /shadow\s*fax/i.test(courierName || "")
      ? await largerAwb(plain, w, h).catch((e) => { console.error("[labelBrand] AWB left at its size:", e?.message || e); return plain; })
      : plain;
    const layers: any[] = [];

    // Courier logo under the order-id barcode, scaled into the empty slot.
    const courierFile = courierLogoFile(courierName);
    let courierInHeader = false;
    if (courierFile) {
      const gray = await sharp(label).greyscale().raw().toBuffer();
      const slot = findSlot(gray, w, h);
      if (slot) {
        const maxH = slot.room;
        // One size on every label (owner, 10 Nov 2026), smaller only if the column is narrower.
        const logo = await sharp(courierFile).resize({ width: Math.round(Math.min(w * 0.28, slot.width * 0.95)), height: maxH, fit: "inside" }).png().toBuffer();
        const lm = await sharp(logo).metadata();
        layers.push({ input: logo, top: slot.top + Math.max(0, slot.room - (lm.height || 0)), left: slot.left });
      } else {
        courierInHeader = true;
      }
    }

    // Header band: our logo, wide, across the top.
    const band = Math.round(w * 0.16);
    const ours = await sharp(path.join(ASSETS, "skinly-logo.png"))
      .resize({ width: Math.round(w * (courierInHeader ? 0.4 : 0.5)), height: Math.round(band * 0.82), fit: "inside" }).png().toBuffer();
    const om = await sharp(ours).metadata();
    const headerLayers: any[] = [{
      input: ours,
      top: Math.round((band - (om.height || 0)) / 2),
      left: courierInHeader ? Math.round(w * 0.05) : Math.round((w - (om.width || 0)) / 2),
    }];
    if (courierInHeader && courierFile) {
      const cl = await sharp(courierFile).resize({ width: Math.round(w * 0.35), height: Math.round(band * 0.6), fit: "inside" }).png().toBuffer();
      const cm = await sharp(cl).metadata();
      headerLayers.push({ input: cl, top: Math.round((band - (cm.height || 0)) / 2), left: w - Math.round(w * 0.05) - (cm.width || 0) });
    }
    // A rule under the header so it reads as part of the label.
    const rule = Math.max(2, Math.round(w * 0.003));
    headerLayers.push({ input: { create: { width: Math.round(w * 0.92), height: rule, channels: 3, background: "#111111" } }, top: band - rule, left: Math.round(w * 0.04) });

    const withCourier = layers.length ? await sharp(label).composite(layers).png().toBuffer() : label;
    // Footer band: the website in large type, for whoever handles the parcel
    // and for the buyer's next order (owner, 10 Nov 2026). The text is a
    // pre-rendered image: the functions server has no fonts to draw it with.
    const foot = Math.round(w * 0.1);
    // Shipmozo leaves white space at the bottom of its label: use it when it is
    // there, so the label keeps its proportions on a 4x6 sheet.
    const g2 = await sharp(withCourier).greyscale().raw().toBuffer();
    let lastInk = h - 1;
    rows: for (; lastInk > 0; lastInk--) { for (let x = Math.round(w * 0.03); x < w - Math.round(w * 0.03); x++) if (g2[lastInk * w + x] < 110) break rows; }
    const inside = h - lastInk > foot * 1.25;
    const footTop = inside ? band + h - foot : band + h;
    const url = await sharp(path.join(ASSETS, "footer-url.png"))
      .resize({ width: Math.round(w * 0.72), height: Math.round(foot * 0.62), fit: "inside" }).png().toBuffer();
    const um = await sharp(url).metadata();
    const footerLayers = [
      { input: { create: { width: Math.round(w * 0.92), height: rule, channels: 3 as const, background: "#111111" } }, top: footTop, left: Math.round(w * 0.04) },
      { input: url, top: footTop + Math.round((foot - (um.height || 0)) / 2), left: Math.round((w - (um.width || 0)) / 2) },
    ];
    const out = await sharp({ create: { width: w, height: h + band + (inside ? 0 : foot), channels: 3, background: "#ffffff" } })
      .composite([...headerLayers, { input: withCourier, top: band, left: 0 }, ...footerLayers])
      .png()
      .toBuffer();
    return `data:image/png;base64,${out.toString("base64")}`;
  } catch (e: any) {
    console.error("[labelBrand] left the label as it came:", e?.message || e);
    return dataUrl;
  }
}
