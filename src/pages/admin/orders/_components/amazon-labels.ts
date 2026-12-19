import type { PDFDocument as Doc } from "pdf-lib";

type Entry = { orderNumber: string; pdf?: Doc; image?: Uint8Array; a4Corner?: boolean };

/** The size chosen in the orders list's Print labels: 4×6 thermal or A4. */
export const savedLabelFormat = (): "4x6" | "a4" => { try { return localStorage.getItem("labelFormat") === "a4" ? "a4" : "4x6"; } catch { return "4x6"; } };

/**
 * Amazon Shipping accepts only its own label at pickup: one page a label, as
 * the courier sent it (no logo, no scaling, no grid). The orders list and the
 * order page both print this same PDF.
 *
 * Shipmozo hands Amazon's label over in the top left corner of an A4 page
 * (`a4Corner`). For 4×6 the page is cut to that corner, at its printed size:
 * the label is 278 × 395 pt, starting 12 pt from the left and 19 pt from the top.
 */
export async function amazonLabelsPdf(entries: Entry[], format: "4x6" | "a4") {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  const errors: Array<{ orderNumber: string; error: string }> = [];
  for (const e of entries) {
    try {
      if (e.image) {
        const isJpg = e.image[0] === 0xff && e.image[1] === 0xd8;
        const img = isJpg ? await out.embedJpg(e.image) : await out.embedPng(e.image);
        // The picture alone on a page of its own proportions, 4 inches wide.
        const W = 288, H = (288 * img.height) / img.width;
        out.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
      } else {
        for (const pg of await out.copyPages(e.pdf!, e.pdf!.getPageIndices())) {
          const { width, height } = pg.getSize();
          if (e.a4Corner && format === "4x6" && Math.abs(width - 595) < 3 && Math.abs(height - 842) < 3) {
            const box = [6.5, height - 433, 288, 432] as const;
            pg.setMediaBox(...box); pg.setCropBox(...box);
          }
          out.addPage(pg);
        }
      }
    } catch (error) {
      errors.push({ orderNumber: e.orderNumber, error: error instanceof Error ? error.message : "Failed to copy Amazon label" });
    }
  }
  return { blob: new Blob([new Uint8Array(await out.save())], { type: "application/pdf" }), errors };
}
