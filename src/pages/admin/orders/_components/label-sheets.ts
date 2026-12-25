import type { PDFDocument as Doc, PDFPage } from "pdf-lib";

export type LabelFormat = "4x6" | "a4";
/** One label as bulkFetchLabels (functions/src/rapidshyp.ts) sends it. */
export type FetchedLabel = { orderNumber: string; pdfBase64?: string; pngBase64?: string; asIs?: boolean; a4Corner?: boolean };
type LabelError = { orderNumber: string; error: string };

export const LABEL_FORMATS: Array<[LabelFormat, string]> = [["4x6", "4×6 label printer (1 a page)"], ["a4", "A4 (4 a page)"]];
/** The size chosen last time labels were printed. */
export const savedLabelFormat = (): LabelFormat => { try { return localStorage.getItem("labelFormat") === "a4" ? "a4" : "4x6"; } catch { return "4x6"; } };
export const saveLabelFormat = (f: LabelFormat) => { try { localStorage.setItem("labelFormat", f); } catch { /* fine */ } };

const A4 = [595.28, 841.89] as const;
const THERMAL = [288, 432] as const; // 4 × 6 in
const CELL_W = A4[0] / 2, CELL_H = A4[1] / 2;
/** Top left, top right, bottom left, bottom right. */
const CELLS = [[0, CELL_H], [CELL_W, CELL_H], [0, 0], [CELL_W, 0]] as const;

const bytesOf = (b64: string) => { const s = atob(b64); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };

/**
 * The labels of any couriers in one PDF: one a page for the 4×6 label printer,
 * or four a page on A4.
 *
 * Amazon Shipping accepts only its own label at pickup, so that one is never
 * redrawn or resized. Shipmozo hands it over in the top left corner of an A4
 * page (`a4Corner`): 278 × 395 pt, 12 pt from the left and 19 pt from the top.
 * That is smaller than a quarter of A4 (298 × 421 pt), so it goes in a cell of
 * the sheet at its printed size (owner, 25 Dec 2026: four Amazon labels came
 * out on four pages). Any other Amazon label (`asIs`) keeps its own page.
 */
export async function makeLabelsPdf(labels: FetchedLabel[], format: LabelFormat): Promise<{ blob: Blob | null; placed: number; pages: number; errors: LabelError[] }> {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  const errors: LabelError[] = [];
  const own: Array<{ orderNumber: string; pdf?: Doc; image?: Uint8Array }> = [];
  let placed = 0, cell = 0, sheet: PDFPage | null = null;

  /** Where the next label goes: a page of its own, or the next free quarter. */
  const nextSpot = () => {
    if (format === "4x6") return { page: out.addPage([...THERMAL]), x: 0, y: 0, w: THERMAL[0], h: THERMAL[1] };
    if (cell % 4 === 0 || !sheet) sheet = out.addPage([...A4]);
    const [x, y] = CELLS[cell++ % 4];
    return { page: sheet, x, y, w: CELL_W, h: CELL_H };
  };
  const embedImage = (b: Uint8Array) => (b[0] === 0xff && b[1] === 0xd8 ? out.embedJpg(b) : out.embedPng(b));

  for (const l of labels) {
    try {
      // Everything that can fail comes before nextSpot(), so a bad label leaves no gap on the sheet.
      if (l.pngBase64) {
        const image = bytesOf(l.pngBase64);
        if (!image.byteLength) throw new Error("Empty label image");
        if (l.asIs) { own.push({ orderNumber: l.orderNumber, image }); continue; }
        const img = await embedImage(image);
        const { page, x, y, w, h } = nextSpot();
        const sc = Math.min(w / img.width, h / img.height);
        page.drawImage(img, { x: x + (w - img.width * sc) / 2, y: y + (h - img.height * sc) / 2, width: img.width * sc, height: img.height * sc });
      } else {
        const bytes = bytesOf(l.pdfBase64 || "");
        if (!bytes.byteLength) throw new Error("Empty PDF data");
        const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const first = pdf.getPage(0), { width, height } = first.getSize();
        const corner = !!l.a4Corner && pdf.getPageCount() === 1 && Math.abs(width - 595) < 3 && Math.abs(height - 842) < 3;
        if (l.asIs && !corner) { own.push({ orderNumber: l.orderNumber, pdf }); continue; }
        if (corner && format === "4x6") {
          const [pg] = await out.copyPages(pdf, [0]);
          const box = [6.5, height - 433, 288, 432] as const;
          pg.setMediaBox(...box); pg.setCropBox(...box);
          out.addPage(pg);
        } else if (corner) {
          // The part of the page around the label, exactly a quarter of A4, with the label in its middle.
          const left = 12 - (CELL_W - 278) / 2, top = height - 19 + (CELL_H - 395) / 2;
          const ep = await out.embedPage(first, { left, right: left + CELL_W, top, bottom: top - CELL_H });
          const { page, x, y } = nextSpot();
          page.drawPage(ep, { x, y, width: CELL_W, height: CELL_H });
        } else {
          const ep = await out.embedPage(first);
          const { page, x, y, w, h } = nextSpot();
          const sc = Math.min(w / ep.width, h / ep.height);
          page.drawPage(ep, { x: x + (w - ep.width * sc) / 2, y: y + (h - ep.height * sc) / 2, width: ep.width * sc, height: ep.height * sc });
        }
      }
      placed++;
    } catch (e) {
      errors.push({ orderNumber: l.orderNumber, error: e instanceof Error ? e.message : "Could not place the label" });
    }
  }

  for (const o of own) {
    try {
      if (o.image) {
        // The picture alone on a page of its own proportions, 4 inches wide.
        const img = await embedImage(o.image);
        const H = (288 * img.height) / img.width;
        out.addPage([288, H]).drawImage(img, { x: 0, y: 0, width: 288, height: H });
      } else for (const pg of await out.copyPages(o.pdf!, o.pdf!.getPageIndices())) out.addPage(pg);
      placed++;
    } catch (e) {
      errors.push({ orderNumber: o.orderNumber, error: e instanceof Error ? e.message : "Could not copy the label" });
    }
  }
  if (!placed) return { blob: null, placed, pages: 0, errors };
  return { blob: new Blob([new Uint8Array(await out.save())], { type: "application/pdf" }), placed, pages: out.getPageCount(), errors };
}

export function downloadPdf(blob: Blob, format: LabelFormat) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `shipping-labels-${format}-${new Date().toISOString().slice(0, 10)}.pdf`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Opens the browser's print window for a PDF, without leaving the page. With the
 * thank-you cards window open (`over`) it opens on that one: it is in front, and
 * a print window on the page behind it would not be seen.
 */
export function printPdf(blob: Blob, over?: Window | null) {
  let page = document;
  try { if (over && !over.closed && over.document.readyState === "complete" && over.document.body) page = over.document; } catch { /* print from this page */ }
  page.getElementById("label-print-frame")?.remove();
  const url = URL.createObjectURL(blob);
  const frame = page.createElement("iframe");
  frame.id = "label-print-frame";
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0";
  frame.onload = () => setTimeout(() => {
    try { frame.contentWindow!.focus(); frame.contentWindow!.print(); } catch { window.open(url, "_blank"); }
  }, 300);
  frame.src = url;
  page.body.appendChild(frame);
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}
