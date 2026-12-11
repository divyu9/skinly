import * as functionsV1 from "firebase-functions/v1";
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { extraOn, sendExtraEmail } from "./emailVia";

/**
 * "We'll tell you when it's back": the email after someone taps Notify me on a sold-out variant.
 * Off until switched on (emailVia.ts extras).
 *
 * Anyone can create a stockNotifications document with any address in it, so an address gets at most
 * three of these a day, and the product's name and link come from our own catalogue, never the request.
 */
const PER_DAY = 3;

export const onRestockRequested = functionsV1.firestore
  .document("stockNotifications/{id}")
  .onCreate(async (snap) => {
    const n = snap.data() as any;
    const to = String(n.userEmail || "").trim().toLowerCase();
    if (n.status !== "waiting" || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return null;
    // A request moved to another listing keeps its first date: not a new ask.
    if (Math.abs(Date.now() - Number(n.createdAt)) > 10 * 60_000) return null;
    const db = admin.firestore();
    if (!(await extraOn(db, "restock_requested"))) return null;

    const variant = ((await db.collection("variants").doc(String(n.variantId)).get()).data() || {}) as any;
    const productId = String(variant.productId || "");
    const product = productId ? ((await db.collection("products").doc(productId).get()).data() || {}) as any : {};
    if (!product.title) return null;

    const day = new Date().toISOString().slice(0, 10);
    const mark = db.collection("rateLimits").doc(`restockMail_${crypto.createHash("sha256").update(to).digest("hex").slice(0, 24)}`);
    const allowed = await db.runTransaction(async (tx) => {
      const m = (await tx.get(mark)).data() as any;
      const count = m?.day === day ? Number(m.count) || 0 : 0;
      if (count >= PER_DAY) return false;
      tx.set(mark, { day, count: count + 1, updatedAt: Date.now() });
      return true;
    });
    if (!allowed) return null;

    const img = String(product.images?.[0]?.url || (typeof product.images?.[0] === "string" ? product.images[0] : "") || "");
    const title = String(variant.title || "");
    await sendExtraEmail(db, "restock_requested", to, "there", {
      productName: String(product.title),
      variantLine: title && !/^default( title)?$/i.test(title) ? `For ${title}` : "",
      productPhoto: img.includes("res.cloudinary.com") ? "" : img.replace(/ /g, "%20"),
      productUrl: `https://goskinly.com/products/${product.slug || ""}?utm_source=email&utm_medium=restock_requested`,
    }, { relatedStockNotificationId: snap.id });
    return null;
  });
