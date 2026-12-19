import type { PDFDocument as Doc } from "pdf-lib";

/**
 * Amazon Shipping accepts only its own label at pickup: one page a label,
 * exactly as the courier sent it (no logo, no scaling, no grid). The orders
 * list and the order page both print this same PDF.
 */
export async function amazonLabelsPdf(entries: Array<{ orderNumber: string; pdf?: Doc; image?: Uint8Array }>) {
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
        (await out.copyPages(e.pdf!, e.pdf!.getPageIndices())).forEach((pg) => out.addPage(pg));
      }
    } catch (error) {
      errors.push({ orderNumber: e.orderNumber, error: error instanceof Error ? error.message : "Failed to copy Amazon label" });
    }
  }
  return { blob: new Blob([new Uint8Array(await out.save())], { type: "application/pdf" }), errors };
}
