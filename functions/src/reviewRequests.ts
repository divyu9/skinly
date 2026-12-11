import * as functionsV1 from "firebase-functions/v1";
import * as admin from "firebase-admin";
import { extraOn } from "./emailVia";
import { orderHasSkin } from "./skinCheck";
import { queueWhatsApp, sendUsecaseEmail } from "./orderNotifications";
import { reviewLinkUrl } from "./reviews";

/**
 * Asking for a review, a few days after the parcel lands.
 *
 * The shop has a reviews collection, an admin page for them, and no way at
 * all for one to arrive: nothing has ever asked a customer for one. For a
 * store selling a £3 skin on looks alone, other people's photographs are the
 * cheapest thing that sells the next one — and every delivered order was a
 * request nobody made.
 *
 * Three days after delivery, not the same evening: the skin has to be on the
 * device before anyone has an opinion worth reading.
 */

const ASK_AFTER_DAYS = 3;
/** The one reminder goes this long after the ask, if no review came. */
const REMIND_AFTER_DAYS = 5;
/** One ask per number in this long, however many orders it has. */
const ONE_PER_PHONE_DAYS = 90;
const PER_RUN = 30;
const USECASE = "review_request";

/*
 * What this used to get wrong, found on 25 Sep with four orders marked asked
 * and not one review in the shop:
 *  - It marked the order before queuing, and queueWhatsApp quietly does
 *    nothing when the usecase is missing — as review_request was. The four
 *    customers were never messaged, and would never be asked again.
 *  - It only looked at orders with deliveredAt three to seven days old. 14 of
 *    the 18 delivered orders predate deliveredAt, so none of them ever
 *    qualified. The date now falls back to the order's last update.
 *  - Its link opened the order page, which has nowhere to write a review.
 *    It now opens /review/<order>, signed like the pay link, where a guest
 *    can rate each product and add photos (reviews.ts).
 * With no upper age, switching the usecase on also asks every earlier buyer,
 * once — a skin still on a phone months later is the review worth having.
 */
export async function sendReviewRequests(
  db: admin.firestore.Firestore,
  opts: { dryRun?: boolean } = {}
): Promise<{ eligible: number; queued: number; orders: string[] }> {
  const now = Date.now();
  const out = { eligible: 0, queued: 0, orders: [] as string[] };

  if (!opts.dryRun) {
    const uc = await db.collection("whatsappUsecases").where("usecaseKey", "==", USECASE).limit(1).get();
    if (uc.empty || uc.docs[0].data().enabled !== true) return out;
  }

  const snap = await db.collection("orders").where("status", "==", "delivered").get();
  const byPhone = new Map<string, { d: admin.firestore.QueryDocumentSnapshot; at: number }>();
  for (const d of snap.docs) {
    const o = d.data() as any;
    // A replacement parcel (reshipOrder): the original order is the one asked about.
    if (o.isDeleted === true || o.isReplacement || o.reviewAskedAt || o.reviewedAt) continue;
    // A manual order gets automatic messages only when the admin switched them on (order page).
    if (o.source === "manual" && o.autoUpdates !== true) continue;
    // Orders from before the move to Firebase carry _creationTime, not createdAt.
    const at = Number(o.deliveredAt) || Number(o.updatedAt) || Number(o.createdAt) || Number(o._creationTime) || 0;
    if (!at || at > now - ASK_AFTER_DAYS * 86400000) continue;
    const phone = String(o.shippingAddress?.phone || o.phone || "").replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) continue;
    const prev = byPhone.get(phone);
    if (!prev || at > prev.at) byPhone.set(phone, { d, at });
  }

  for (const [phone, { d }] of byPhone) {
    if (out.queued >= PER_RUN) break;
    const mark = db.collection("reviewAsks").doc(phone);
    const last = Number((await mark.get()).data()?.lastAt) || 0;
    if (last > now - ONE_PER_PHONE_DAYS * 86400000) continue;

    const o = d.data() as any;
    const orderNumber = String(o.orderNumber || d.id);
    out.eligible++;
    out.orders.push(orderNumber);
    if (opts.dryRun) continue;

    const items = Array.isArray(o.items) ? o.items : [];
    const link = reviewLinkUrl(d.id, "whatsapp");
    const ok = await queueWhatsApp(db, USECASE, phone, {
      customer_name: String(o.shippingAddress?.fullName || o.customerName || "there").trim().split(/\s+/)[0],
      order_number: orderNumber.replace(/^#/, ""),
      product_name: String(items[0]?.productTitle || "your skin").slice(0, 60),
      review_link: link,
      product_url: link,
      shop_url: "https://goskinly.com",
      company_name: "GoSkinly",
    }, d.id).catch(() => false);
    if (!ok) continue;

    await d.ref.update({ reviewAskedAt: Date.now() });
    await mark.set({ lastAt: Date.now(), orderId: d.id });
    out.queued++;
  }

  /*
   * One reminder, five days after the ask, to whoever has not reviewed yet —
   * and never a third message. Most people mean to and forget; a second
   * nudge roughly doubles what one message brings in.
   */
  let reminded = 0;
  for (const d of snap.docs) {
    if (opts.dryRun || out.queued + reminded >= PER_RUN) break;
    const o = d.data() as any;
    const asked = Number(o.reviewAskedAt) || 0;
    if (o.isDeleted === true || !asked || o.reviewedAt || o.reviewRemindedAt || asked > now - REMIND_AFTER_DAYS * 86400000) continue;
    const phone = String(o.shippingAddress?.phone || o.phone || "").replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) continue;
    const items = Array.isArray(o.items) ? o.items : [];
    const link = reviewLinkUrl(d.id, "whatsapp_reminder");
    const ok = await queueWhatsApp(db, USECASE, phone, {
      customer_name: String(o.shippingAddress?.fullName || o.customerName || "there").trim().split(/\s+/)[0],
      order_number: String(o.orderNumber || d.id).replace(/^#/, ""),
      product_name: String(items[0]?.productTitle || "your skin").slice(0, 60),
      review_link: link,
      product_url: link,
      shop_url: "https://goskinly.com",
      company_name: "GoSkinly",
    }, d.id).catch(() => false);
    if (!ok) continue;
    await d.ref.update({ reviewRemindedAt: Date.now() });
    reminded++;
  }

  if (out.queued || reminded) console.log("sendReviewRequests", { ...out, reminded });
  return out;
}

/**
 * The two emails after a delivery, each off until switched on (emailVia.ts):
 * the installation guide 1–3 days after, the review request 3–10 days after.
 * The upper ages keep a fresh switch from mailing every old customer. One of
 * each per order; a day's run sends an order at most one of them.
 */
export async function sendAfterDeliveryEmails(db: admin.firestore.Firestore): Promise<{ guide: number; review: number }> {
  const out = { guide: 0, review: 0 };
  const [guideOn, reviewOn] = await Promise.all([extraOn(db, "install_guide"), extraOn(db, "review_request")]);
  if (!guideOn && !reviewOn) return out;
  const now = Date.now();
  const DAY = 86400000;
  const snap = await db.collection("orders").where("deliveredAt", ">", now - 10 * DAY).get();
  for (const d of snap.docs) {
    if (out.guide + out.review >= PER_RUN) break;
    const o = d.data() as any;
    if (o.status !== "delivered" || o.isDeleted === true || o.isReplacement) continue;
    if (o.source === "manual" && o.autoUpdates !== true) continue;
    const age = now - Number(o.deliveredAt);
    if (guideOn && !o.installGuideMailedAt && age >= DAY && age < 3 * DAY) {
      // Only a glass, a case or a charger skin in the box: nothing to guide.
      if (!(await orderHasSkin(db, o.items))) continue;
      if (await sendUsecaseEmail(db, o, d.id, "install_guide").catch(() => false)) {
        await d.ref.update({ installGuideMailedAt: now });
        out.guide++;
      }
    } else if (reviewOn && !o.reviewMailedAt && !o.reviewedAt && age >= ASK_AFTER_DAYS * DAY) {
      if (await sendUsecaseEmail(db, o, d.id, "review_request").catch(() => false)) {
        await d.ref.update({ reviewMailedAt: now });
        out.review++;
      }
    }
  }
  if (out.guide || out.review) console.log("sendAfterDeliveryEmails", out);
  return out;
}

/**
 * Once a day, late morning.
 *
 * 05:30 UTC is 11:00 in Agra — after people are up, well before the evening,
 * and nowhere near the hours when a message reads as spam.
 */
export const dailyReviewRequests = functionsV1
  .runWith({ memory: "256MB", timeoutSeconds: 300 })
  .pubsub.schedule("30 5 * * *")
  .timeZone("UTC")
  .onRun(async () => {
    const db = admin.firestore();
    await sendReviewRequests(db);
    await sendAfterDeliveryEmails(db).catch((e) => console.error("sendAfterDeliveryEmails failed", e?.message || e));
    return null;
  });
