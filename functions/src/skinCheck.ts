import * as admin from "firebase-admin";

/**
 * Is there a skin to apply in this order? The "how to apply your skin" email, and that part of the order emails,
 * make no sense for a parcel of only a tempered glass, a screen guard, a case or a charger skin.
 * Told from the product (productCategory "skin", and not a charger's); from the title when the product is gone.
 */
export function isApplySkin(product: any, title: string): boolean {
  if (product?.productCategory) return product.productCategory === "skin" && product.gadgetCategory !== "charger";
  return /\bskins?\b/i.test(title) && !/\bcharger\b/i.test(title);
}

export async function orderHasSkin(db: admin.firestore.Firestore, items: any[]): Promise<boolean> {
  const list = Array.isArray(items) ? items : [];
  const ids = [...new Set(list.map((i) => String(i?.productId || "")).filter((x) => x && !x.includes("/")))].slice(0, 30);
  const found = new Map<string, any>();
  if (ids.length) {
    try {
      const docs = await db.getAll(...ids.map((x) => db.collection("products").doc(x)), { fieldMask: ["productCategory", "gadgetCategory"] });
      for (const d of docs) if (d.exists) found.set(d.id, d.data());
    } catch (e: any) { console.error("orderHasSkin: products not read, going by titles", e?.message || e); }
  }
  return list.some((i) => isApplySkin(found.get(String(i?.productId || "")), String(i?.productTitle || "")));
}
