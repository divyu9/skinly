import { orderHasSkin } from "./skinCheck";
import { emailRoute, EXTRA_TEMPLATES, extraOn, sendEmailVia, sendExtraEmail } from "./emailVia";
import { msg91Ref } from "./emailEvents";
import { onCall, HttpsError } from "firebase-functions/v1/https";
import { requireAdmin } from "./auth";
import * as crypto from "crypto";
import * as admin from "firebase-admin";
import { describeItems } from "./ordersAdmin";
import { transactionalFrom } from "./mailFrom";

/**
 * Tells the customer, and you, that an order exists.
 *
 * Nothing did this. `placeOrder` wrote the order and stopped, so an order
 * placed on a fully working site with a valid MSG91 key and every usecase
 * enabled still reached nobody. The two orders placed since the site came back
 * both produced zero messages, which is how the gap showed up.
 *
 * Timing follows the original: a COD order notifies the moment it is placed,
 * an online order only once PhonePe confirms the money. Telling someone "we've
 * got your order" before they have paid is worse than saying nothing.
 *
 * Everything here is best-effort and guarded. An order must never fail, or be
 * lost, because a message could not go out.
 */


/** Where "View Your Order" should point. */
export function orderLinkFor(orderId: string): string {
  const site = (process.env.SITE_URL || "https://goskinly.com").replace(/\/+$/, "");
  /*
   * Signed, so the customer's own link opens their full order (name, address,
   * tracking) even when they checked out as a guest; the same URL without the
   * key shows only what was bought (orderView.ts). The key is payLink's
   * linkToken("view", id), written out here because payLink imports this file.
   */
  const secret = process.env.PAY_LINK_SECRET || "";
  const k = secret ? crypto.createHmac("sha256", secret).update(`view:${orderId}`).digest("base64url").slice(0, 16) : "";
  return `${site}/orders/${orderId}${k ? `?k=${k}` : ""}`;
}

/**
 * The image the mail should show, or nothing.
 *
 * 55 of 144 orders carry a res.cloudinary.com image, and that account was
 * wiped — every one of those URLs now answers 401. The template wraps the
 * picture in {{#if productImage}}, so sending an empty string drops the block
 * entirely and the mail looks deliberate, where a dead URL would show a broken
 * image icon next to "Here's what you picked — looking good!".
 */
function usableImage(items: any[]): string {
  const url = String(items?.[0]?.productImage || "");
  if (!url || url.includes("res.cloudinary.com")) return "";
  return url;
}

/**
 * The courier's own tracking page for the parcel (the order page's
 * courierTrackUrl, same rules), or the order page before there is an AWB.
 */
export function trackingLinkFor(order: any, orderId: string): string {
  if (/^https?:\/\//i.test(String(order?.trackingUrl || ""))) return String(order.trackingUrl);
  const awb = String(order?.awbNumber || order?.parentAwbNumber || "").trim();
  if (!awb) return orderLinkFor(orderId);
  return order?.shippingProvider === "delhivery"
    ? `https://www.delhivery.com/track-v2/package/${encodeURIComponent(awb)}`
    : `https://app.rapidshyp.com/t/${encodeURIComponent(awb)}`;
}

/** Queues one WhatsApp message, if that usecase is switched on. */
export async function queueWhatsApp(
  db: admin.firestore.Firestore,
  usecaseKey: string,
  phone: string,
  variables: Record<string, string>,
  orderId: string
): Promise<boolean> {
  const digits = String(phone || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(digits)) return false;

  const uc = await db.collection("whatsappUsecases").where("usecaseKey", "==", usecaseKey).limit(1).get();
  if (uc.empty || uc.docs[0].data().enabled !== true) return false;

  const msg = await db.collection("whatsappMessages").add({
    usecaseKey,
    recipientPhone: digits,
    relatedOrderId: orderId,
    variables,
    status: "pending",
    createdAt: Date.now(),
  });
  await db.collection("whatsappQueue").add({
    messageId: msg.id,
    status: "pending",
    attempts: 0,
    scheduledFor: Date.now(),
    createdAt: Date.now(),
  });
  return true;
}

/**
 * Sends one of the order mails, if the key and that template allow it.
 *
 * One sender for every usecase rather than one per mail: the four templates
 * take the same six variables, and the only thing that differs between
 * "confirmed" and "dispatched" is which row of emailUsecaseTemplates is read.
 */
export async function sendUsecaseEmail(
  db: admin.firestore.Firestore,
  order: any,
  orderId: string,
  usecaseKey: string
): Promise<boolean> {
  const extra = !!EXTRA_TEMPLATES[usecaseKey];   // a mail MSG91 has no template for
  const authkey = process.env.MSG91_AUTH_TOKEN || "";
  if (!authkey && !extra) return false;

  const to = String(order.email || order.customerEmail || order.guestEmail || "");
  if (!to) return false;

  let t: any = null;
  if (extra) {
    if (!(await extraOn(db, usecaseKey))) return false;
  } else {
    const tpl = await db.collection("emailUsecaseTemplates")
      .where("usecaseKey", "==", usecaseKey).limit(1).get();
    if (tpl.empty || tpl.docs[0].data().enabled !== true) return false;
    t = tpl.docs[0].data();
  }

  const items = Array.isArray(order.items) ? order.items : [];
  const name = order.shippingAddress?.fullName || order.customerName || "Customer";
  const total = Number(order.total ?? order.amountPayable) || 0;

  // Delivered: the review link, and what a review pays (settings/reviewRewards,
  // on the goods — not shipping — as the order page shows it).
  let reviewLink = "", reviewRewardLine = "";
  if (usecaseKey === "order_delivered" || usecaseKey === "review_request") {
    const { reviewLinkUrl } = await import("./reviews");
    reviewLink = reviewLinkUrl(orderId, "email");
    const r = (await db.collection("settings").doc("reviewRewards").get()).data() as any;
    const goods = Math.max(0, (Number(order.itemsTotal) || items.reduce((s: number, i: any) => s + (Number(i?.price) || 0) * (Number(i?.quantity) || 1), 0)) - (Number(order.couponDiscount) || 0));
    if (r?.enabled !== false) {
      const photoPct = Number(r?.photoPct ?? 10), textPct = Number(r?.textPct ?? 5), max = Number(r?.maxAmount ?? 50);
      const best = Math.min(max, Math.round((goods * photoPct) / 100));
      if (best > 0) reviewRewardLine = `Get up to ₹${best} back in your Skinly wallet — ${photoPct}% with a photo, ${textPct}% for a written review.`;
    }
  }

  const variables: Record<string, string> = {
          customerName: name,
          orderNumber: String(order.orderNumber || "Pending"),
          productName: describeItems(items),
          amount: `₹${total.toFixed(2)}`,
          productImage: usableImage(items),
          orderLink: orderLinkFor(orderId),
          /*
           * For the condition-free templates (MSG91 prints {{#if}} as text):
           * a picture that is never empty, and whole sentences.
           */
          firstName: String(name).trim().split(/\s+/)[0] || "there",
          productPhoto: usableImage(items) || "https://mailer-prod-api-assets.s3.ap-southeast-2.amazonaws.com/templates/1765380300-outbound-23404-Skinly_Logo.png",
          itemLine: `${items.reduce((s: number, i: any) => s + (Number(i?.quantity) || 1), 0)} item${items.reduce((s: number, i: any) => s + (Number(i?.quantity) || 1), 0) === 1 ? "" : "s"}`,
          paymentLine: String(order.paymentMethod || "").toLowerCase() === "cod"
            ? `Cash on delivery — ₹${Math.max(0, total - (Number(order.prepaidAmount) || 0)).toFixed(0)} to pay at the door`
            : "Paid online",
          shipTo: [order.shippingAddress?.city, order.shippingAddress?.state].filter(Boolean).join(", "),
          reviewLink: reviewLink || orderLinkFor(orderId),
          reviewRewardLine,
          // Dispatched: the parcel's AWB, courier and the courier's own tracking page
          // (the order page's courierTrackUrl, same rules), and the expected date.
          awbNumber: String(order.awbNumber || "—"),
          courierName: String(order.courierName || (order.shippingProvider === "delhivery" ? "Delhivery" : order.awbNumber ? "RapidShyp" : "Our courier partner")),
          trackingUrl: trackingLinkFor(order, orderId),
          deliveryLine: Number(order.expectedDeliveryAt) > Date.now()
            ? `Expected by ${new Date(Number(order.expectedDeliveryAt) + 5.5 * 3600000).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" })}`
            : "We'll send you updates on WhatsApp as it moves",
        };
  // Backendwala's copies leave the "how to apply" parts out when the order has no skin in it.
  if (extra || (await emailRoute(db, usecaseKey)) === "backendwala") variables.hasSkin = (await orderHasSkin(db, items)) ? "yes" : "no";
  if (extra) return sendExtraEmail(db, usecaseKey, to, name, variables, { recipientUserId: order.userId || null, relatedOrderId: orderId });

  const res = await sendEmailVia(db, usecaseKey, authkey, {
      template_id: t.msg91TemplateId,
      recipients: [{
        to: [{ email: to, name }],
        variables,
      }],
      from: transactionalFrom("GoSkinly"),
      domain: "mail.goskinly.com",
    });

  const text = res.text;
  await db.collection("emailMessages").add({
    createdAt: Date.now(),
    recipientEmail: to,
    recipientUserId: order.userId || null,
    usecaseKey,
    templateName: t.templateName || usecaseKey,
    msg91TemplateId: t.msg91TemplateId,
    relatedOrderId: orderId,
    status: res.ok ? "sent" : "failed",
    ...(res.ok ? { providerId: msg91Ref(text) } : { errorMessage: text.slice(0, 500) }),
    retryCount: 0,
  });
  if (!res.ok) console.error(`${usecaseKey} email failed`, { orderId, status: res.status, text });
  return res.ok;
}

/**
 * Fires every notification an order should produce, exactly once.
 *
 * The `orderNotifiedAt` flag is set first and checked in a transaction: a COD
 * order and a late PhonePe callback can both arrive at this, and two "we've got
 * your order" messages for one order is the kind of thing customers screenshot.
 */
export async function notifyOrderPlaced(
  db: admin.firestore.Firestore,
  orderId: string
): Promise<void> {
  const ref = db.collection("orders").doc(orderId);

  const order = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const data = snap.data() as any;
    if (data.orderNotifiedAt) return null;
    tx.update(ref, { orderNotifiedAt: Date.now() });
    return data;
  });
  if (!order) return;

  const items = Array.isArray(order.items) ? order.items : [];
  const name = order.shippingAddress?.fullName || order.customerName || "Customer";
  const orderNumber = String(order.orderNumber || "Pending");
  const total = Number(order.total ?? order.amountPayable) || 0;
  const productNames = items.map((i: any) => i?.productTitle).filter(Boolean).join(", ");
  // The picture both order templates carry in their header (a collage past one product).
  const { whatsappHeaderImage } = await import("./waImage");
  const headerImage = await whatsappHeaderImage(`order-${orderId}`, items).catch(() => "https://goskinly.com/og-default.jpg");

  const results = await Promise.allSettled([
    // Names come from each usecase's own variableMapping, not from guesswork:
    // order_received declares order_total, admin_new_order declares
    // order_amount, and Authkey drops anything it does not recognise.
    queueWhatsApp(db, "order_received", order.shippingAddress?.phone || order.phone || "", {
      customer_name: name,
      order_number: orderNumber,
      order_total: total.toFixed(2),
      product_name: productNames,
      header_image: headerImage,
    }, orderId),

    (async () => {
      // The admin's own number is configuration, not customer data, so it is
      // read fresh rather than baked into the order.
      const cfg = await db.doc("whatsappSettings/adminNotifications").get();
      const adminPhone = cfg.exists ? String((cfg.data() as any)?.adminPhone || "") : "";
      if (!adminPhone) return false;
      const mode = String(order.paymentMethod || "").toLowerCase() === "cod" ? "COD" : "Prepaid";
      return queueWhatsApp(db, "admin_new_order", adminPhone, {
        order_number: orderNumber,
        order_amount: total.toFixed(2),
        customer_name: name,
        number_of_products: String(items.length),
        payment_mode: mode,
        header_image: headerImage,
      }, orderId);
    })(),

    sendUsecaseEmail(db, order, orderId, "order_confirmed"),

    // "New order!" to the shop's own inbox (settings/adminAlerts).
    import("./adminOrderEmail").then((m) => m.sendAdminOrderEmail(db, order, orderId)),
  ]);

  const [customerWa, adminWa, mail, adminMail] = results.map((r) =>
    r.status === "fulfilled" ? r.value : false
  );
  console.log("notifyOrderPlaced", { orderId, orderNumber, customerWa, adminWa, mail, adminMail });
}


/**
 * "Order received" on one channel, on the admin's say-so: the buttons on a
 * manual order's page. A manual order sends nothing by itself (the shop may
 * be entering an order taken on a call, a repeat, or a test), so the admin
 * decides. Sending again is allowed — it is a button, pressed on purpose —
 * and each send is in the order's message history like any other.
 */
export const sendOrderConfirmation = onCall(async (data: any, context: any) => {
    await requireAdmin(context);
    const orderId = String(data?.orderId || "");
    const channel = data?.channel === "email" ? "email" : data?.channel === "whatsapp" ? "whatsapp" : "";
    if (!orderId || !channel) throw new HttpsError("invalid-argument", "orderId and channel (whatsapp | email) are required");
    const db = admin.firestore();
    const ref = db.collection("orders").doc(orderId);
    const order = (await ref.get()).data() as any;
    if (!order) throw new HttpsError("not-found", "No such order");
    if (!order.orderNumber) throw new HttpsError("failed-precondition", "The order has no number yet — it gets one once it is paid or COD");

    let ok = false;
    if (channel === "whatsapp") {
      const phone = order.shippingAddress?.phone || order.phone || "";
      if (!phone) throw new HttpsError("failed-precondition", "The order has no phone number");
      const items = Array.isArray(order.items) ? order.items : [];
      const { whatsappHeaderImage } = await import("./waImage");
      const headerImage = await whatsappHeaderImage(`order-${orderId}`, items).catch(() => "https://goskinly.com/og-default.jpg");
      ok = !!(await queueWhatsApp(db, "order_received", phone, {
        customer_name: order.shippingAddress?.fullName || order.customerName || "Customer",
        order_number: String(order.orderNumber),
        order_total: (Number(order.total ?? order.amountPayable) || 0).toFixed(2),
        product_name: items.map((i: any) => i?.productTitle).filter(Boolean).join(", "),
        header_image: headerImage,
      }, orderId));
    } else {
      if (!order.email) throw new HttpsError("failed-precondition", "The order has no email address");
      ok = !!(await sendUsecaseEmail(db, order, orderId, "order_confirmed"));
    }
    if (!ok) throw new HttpsError("unavailable", `The ${channel === "email" ? "email" : "WhatsApp"} could not be sent — see the order's message history`);
    await ref.update({ [`confirmationSent.${channel}`]: Date.now() });
    return { ok: true };
});

/**
 * Tells the customer their packing video is up (Admin › order › Packing video
 * uploads it to R2), with the rules for receiving the parcel, on WhatsApp and
 * email — usecase "packing_video" on both. The order link opens the full
 * order page, where the video plays with those rules beside it.
 *
 * Called by the packing panel after the first video goes online, and by its
 * "Send to customer" button. Nothing is sent until the usecase is switched on
 * with an approved template (WhatsApp: Admin › WhatsApp; email: MSG91), so
 * the answer says which channel actually went.
 */
export const sendPackingVideoNotice = onCall(async (data: any, context: any) => {
  await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  if (!orderId) throw new HttpsError("invalid-argument", "orderId is required");
  const db = admin.firestore();
  const ref = db.collection("orders").doc(orderId);
  const order = (await ref.get()).data() as any;
  if (!order) throw new HttpsError("not-found", "No such order");
  const videos = (Array.isArray(order.packingVideos) ? order.packingVideos : []).filter((v: any) => v?.url);
  if (!videos.length) throw new HttpsError("failed-precondition", "This order has no packing video online yet");

  const name = String(order.shippingAddress?.fullName || order.customerName || "Customer");
  const phone = String(order.shippingAddress?.phone || order.phone || "");
  const [whatsapp, email] = await Promise.all([
    queueWhatsApp(db, "packing_video", phone, {
      customer_name: name,
      first_name: name.trim().split(/\s+/)[0] || "there",
      order_number: String(order.orderNumber || order.checkoutRef || "your order"),
      order_link: orderLinkFor(orderId),
      awb_number: String(order.awbNumber || order.parentAwbNumber || "on your label"),
    }, orderId).catch(() => false),
    sendUsecaseEmail(db, order, orderId, "packing_video").catch(() => false),
  ]);
  if (whatsapp || email) {
    await ref.update({ packingVideoNotice: { at: Date.now(), whatsapp: !!whatsapp, email: !!email } });
  }
  return { whatsapp: !!whatsapp, email: !!email };
});
