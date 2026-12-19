import { onCall, HttpsError } from "firebase-functions/v1/https";
import * as admin from "firebase-admin";
import { requireAdmin } from "./auth";
import { enforceDailyRateLimit } from "./rate-limit";
import { normalizeOrderStatus, setOrderStatus } from "./orderStatus";
import { cancelDelhiveryWaybill, delhiveryLabelLink } from "./delhiveryApi";
import { isConfirmedOrder } from "./materials";

/** What the shipping label calls every item (couriers print it). Generic on purpose. */
const LABEL_ITEM_NAME = "Accessories";

/**
 * RapidShyp shipment creation.
 *
 * This was a stub after the Convex migration: it skipped the API call
 * entirely, wrote the literal AWB "AWB123456789" onto the order, marked it
 * SHIPPED and reported success. The admin saw "Shipment created!" and nothing
 * existed at the courier — the worst possible failure, because it looks like it
 * worked. This is the pre-migration implementation restored, reading the order
 * out of Firestore rather than through Convex queries.
 */

const getRapidShypConfig = () => {
  const apiKey = process.env.RAPIDSHYP_API_KEY || "";
  const apiUrl = process.env.RAPIDSHYP_API_URL || "https://api.rapidshyp.com/rapidshyp/apis/v1/wrapper";
  if (!apiKey) {
    throw new HttpsError("failed-precondition", "RapidShyp API key not configured.");
  }
  // The order-only endpoint sits beside the wrapper: create_order books the
  // order in the panel and leaves the courier to be chosen there.
  const orderUrl = process.env.RAPIDSHYP_ORDER_URL || apiUrl.replace(/\/wrapper\/?$/, "/create_order");
  return { apiKey, apiUrl, orderUrl };
};

/**
 * The pickup point the parcel leaves from, by the name RapidShyp knows it by.
 *
 * It lives in the shipping settings so that renaming a pickup address in the
 * RapidShyp panel is an admin edit, not a redeploy: RapidShyp matches this
 * string exactly and answers "Pickup address not found with pickup address
 * name" when it does not, which is a whole day's shipments stuck.
 */
async function pickupNames(db: admin.firestore.Firestore) {
  const snap = await db.collection("settings").doc("shipping").get();
  const s = snap.exists ? (snap.data() as any) : {};
  return {
    pickup: String(s.rapidshypPickupName || process.env.RAPIDSHYP_PICKUP_NAME || "SKINLY").trim(),
    store: String(s.rapidshypStoreName || process.env.RAPIDSHYP_STORE_NAME || "DEFAULT").trim(),
  };
}

/**
 * RapidShyp answers 200 with {"status":"FAILED"} when it refuses an order, so
 * a failure has to be read out of the body rather than the status code. Left
 * unread, the admin saw the raw JSON and no idea what to fix.
 */
function refusal(result: any, pickup: string): string | null {
  const status = String(result?.status || "").toUpperCase();
  if (status && status !== "SUCCESS" && status !== "SUCCESSFUL") {
    const remarks = String(result?.remarks || result?.message || "RapidShyp refused this order");
    return /pickup address/i.test(remarks)
      ? `${remarks} We sent "${pickup}". Open the RapidShyp panel, copy the pickup location name exactly as it appears there, and save it in Admin → Shipping.`
      : remarks;
  }
  return null;
}

/** A finite number, or null. */
const num = (v: any): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Orders written by different generations of checkout disagree about their
 * money fields; 43 of them carry no `subtotal` or `shippingFee` at all. The
 * courier needs real figures, so they are derived the same way the admin UI
 * derives them rather than defaulted to zero.
 */
export function orderMoney(order: any, items: any[]) {
  const lineTotal = items.reduce(
    (sum, it) => sum + (num(it?.price) ?? 0) * (num(it?.quantity) ?? 1),
    0
  );
  const shippingFee = num(order?.shippingFee) ?? 0;
  const codFee = num(order?.codFee) ?? 0;
  const subtotal =
    num(order?.subtotal) ?? num(order?.itemsTotal) ?? (items.length ? lineTotal : 0);
  const total = num(order?.total) ?? num(order?.amountPayable) ?? subtotal + shippingFee + codFee;
  return { subtotal, shippingFee, codFee, total };
}

function emailOf(order: any): string {
  return String(order?.email || order?.customerEmail || order?.guestEmail || order?.user?.email || "");
}

/** Pulls the readable message out of whatever shape RapidShyp returned. */
function describeError(status: number, body: string): string {
  try {
    const j = JSON.parse(body);
    if (j.message) return String(j.message);
    if (typeof j.error === "string") return j.error;
    if (j.error) return JSON.stringify(j.error);
    if (Array.isArray(j.errors)) {
      return j.errors
        .map((e: any) => (e?.field ? `${e.field}: ${e.message}` : e?.message || JSON.stringify(e)))
        .join(", ");
    }
    if (j.errors) return JSON.stringify(j.errors);
    if (j.details) return typeof j.details === "string" ? j.details : JSON.stringify(j.details);
    return JSON.stringify(j);
  } catch {
    return body || `RapidShyp API error (${status})`;
  }
}

/**
 * Everything RapidShyp needs for one order: the same body for a shipment
 * (wrapper) and for an order on its own (create_order), so the two can never
 * describe the same parcel differently.
 */
/**
 * A real SKU for every line, and no SKU twice.
 *
 * Orders never kept the SKU — placeOrder looked each variant up to price it
 * and threw the rest away — so this sent `item.sku || item.variant`, which is
 * always the variant's name. RapidShyp answered "Invalid stock keeping unit"
 * for "iPhone 12", and "Same sku cannot be in multiple order" for #4030, whose
 * two MacBook skins were both "Only Top".
 *
 * Orders placed from now on carry their SKU. For the ones that do not, in
 * order of trust: the variant as it stands today; the SKU the mockup image was
 * named after, which survives the product being deleted (#4030's third line
 * is a product that no longer exists, pictured as `..._R-41-MBLP.jpg`); and
 * last a made-up one, deterministic and free of spaces, so the shipment still
 * goes out and the label says which line it was.
 *
 * Two lines of the same product and variant are one line with more units.
 * Two different things that land on one SKU keep both, the second suffixed —
 * merging those would under-declare what is in the box.
 */
// RapidShyp takes letters, digits, "-" and "_" only: "SG-iPhn15/16-2P" came back
// "Invalid stock keeping unit". Anything else becomes "-", consistently, so one
// SKU always maps to the same RapidShyp SKU.
const cleanSku = (s: string) => s.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");

async function resolveLines(db: admin.firestore.Firestore, items: any[]) {
  const pids = [...new Set(items.map((i) => String(i?.productId || "")).filter(Boolean))];
  const live = new Map<string, string>();
  for (let i = 0; i < pids.length; i += 30) {
    const snap = await db.collection("variants").where("productId", "in", pids.slice(i, i + 30)).get();
    for (const d of snap.docs) {
      const v = d.data() as any;
      if (v.sku) live.set(`${v.productId}::${v.title}`, String(v.sku));
    }
  }
  const fromImage = (url: unknown) => {
    const m = String(url || "").match(/_([A-Za-z]+-\d+(?:-[A-Za-z0-9]+)?)\.(?:jpe?g|png|webp)$/);
    return m ? m[1] : "";
  };

  const byLine = new Map<string, any>();
  for (const item of items) {
    const key = `${item?.productId}::${item?.variant}`;
    const seen = byLine.get(key);
    if (seen) { seen.units += Number(item?.quantity) || 1; continue; }
    const raw = item?.sku || live.get(key) || fromImage(item?.productImage)
      || `NA-${String(item?.productId || "x").slice(0, 8)}-${item?.variant || "item"}`;
    byLine.set(key, { item, sku: cleanSku(String(raw)), units: Number(item?.quantity) || 1 });
  }

  const used = new Map<string, number>();
  return [...byLine.values()].map((line) => {
    const n = (used.get(line.sku) || 0) + 1;
    used.set(line.sku, n);
    return { ...line, sku: n === 1 ? line.sku : `${line.sku}-${n}` };
  });
}

/**
 * The parcel's weight and size: added up from the items (a product's weight,
 * 100 g when unset; its size averaged, 10×10×2 cm when unset), unless the
 * admin measured the box (order page or orders list › Package, saved as
 * packageOverride) — which wins, field by field. What RapidShyp and Delhivery
 * are sent.
 */
export function packageOf(order: any, physical: any[], products: Map<string, any>) {
  let totalWeight = 0, totalLength = 0, totalBreadth = 0, totalHeight = 0;
  for (const item of physical) {
    const p = products.get(String(item?.productId)) || {};
    totalWeight += (num(p.weight) ?? 100) * (num(item?.quantity) ?? 1);
    totalLength += num(p.length) ?? 10;
    totalBreadth += num(p.breadth) ?? 10;
    totalHeight += num(p.height) ?? 2;
  }
  const count = Math.max(1, physical.length);
  const computed = {
    weightGrams: Math.max(1, Math.round(totalWeight)),
    lengthCm: Math.ceil(totalLength / count),
    breadthCm: Math.ceil(totalBreadth / count),
    heightCm: Math.ceil(totalHeight / count),
  };
  const o = order?.packageOverride || {};
  const pos = (v: unknown) => (num(v) !== null && num(v)! > 0 ? num(v)! : null);
  const effective = {
    weightGrams: Math.round(pos(o.weightGrams) ?? computed.weightGrams),
    lengthCm: Math.ceil(pos(o.lengthCm) ?? computed.lengthCm),
    breadthCm: Math.ceil(pos(o.breadthCm) ?? computed.breadthCm),
    heightCm: Math.ceil(pos(o.heightCm) ?? computed.heightCm),
  };
  const overridden = ["weightGrams", "lengthCm", "breadthCm", "heightCm"].some((k) => pos(o[k]) !== null);
  return { computed, effective, overridden };
}

/** Package figures for a page of orders at once (Admin › Orders list), with one read per product. */
export const getOrderPackages = onCall(async (data: any, context: any) => {
  await requireAdmin(context);
  const ids: string[] = (Array.isArray(data?.orderIds) ? data.orderIds : []).map(String).filter(Boolean).slice(0, 200);
  if (!ids.length) return {};
  const db = admin.firestore();
  const orders = await db.getAll(...ids.map((id) => db.collection("orders").doc(id)));
  const pids = [...new Set(orders.flatMap((o) => ((o.data() as any)?.items || []).map((i: any) => String(i?.productId || "")).filter(Boolean)))];
  const products = new Map<string, any>();
  for (let i = 0; i < pids.length; i += 100) {
    const docs = await db.getAll(...pids.slice(i, i + 100).map((id) => db.collection("products").doc(id)));
    docs.forEach((d) => { if (d.exists) products.set(d.id, d.data()); });
  }
  const out: Record<string, unknown> = {};
  for (const o of orders) {
    if (!o.exists) continue;
    const order = o.data() as any;
    const physical = (order.items || []).filter((i: any) => products.get(String(i?.productId))?.productType !== "digital");
    out[o.id] = packageOf(order, physical, products);
  }
  return out;
});

export async function buildOrderPayload(orderId: string) {
  const db = admin.firestore();
  const orderRef = db.collection("orders").doc(orderId);
  const orderDoc = await orderRef.get();
  if (!orderDoc.exists) throw new HttpsError("not-found", "Order not found");

  const order = orderDoc.data()!;
  const items: any[] = Array.isArray(order.items) ? order.items : [];

  if (!order.shippingAddress?.phone) {
    throw new HttpsError("failed-precondition", "Order is missing a phone number in the shipping address");
  }
  if (!order.shippingAddress?.pincode) {
    throw new HttpsError("failed-precondition", "Order is missing a pincode in the shipping address");
  }
  if (!items.length) {
    throw new HttpsError("failed-precondition", "Order has no items");
  }

  // Weight and dimensions come off the products, not the order lines.
  const productIds = [...new Set(items.map((i) => i?.productId).filter(Boolean))] as string[];
  const productDocs = productIds.length
    ? await db.getAll(...productIds.map((id) => db.collection("products").doc(id)))
    : [];
  const products = new Map<string, any>();
  productDocs.forEach((d) => { if (d.exists) products.set(d.id, d.data()); });

  const physical = items.filter((i) => products.get(String(i?.productId))?.productType !== "digital");
  if (!physical.length) {
    throw new HttpsError("failed-precondition", "Order contains only digital products, no shipment required");
  }

  const { computed, effective } = packageOf(order, physical, products);
  const packageWeightInGrams = effective.weightGrams;
  const avgLength = effective.lengthCm;
  const avgBreadth = effective.breadthCm;
  const avgHeight = effective.heightCm;

  const money = orderMoney(order, items);
  if (!(money.total > 0)) {
    throw new HttpsError("failed-precondition", "Order total is missing or invalid");
  }
  for (const item of items) {
    if (!(num(item?.price)! > 0)) {
      throw new HttpsError(
        "failed-precondition",
        `Item price is missing or invalid for ${item?.productTitle || "an item"}`
      );
    }
  }

  const isCod = String(order.paymentMethod || "").toLowerCase() === "cod";
  const paymentMethod = isCod ? "COD" : "Prepaid";
  const codValue = isCod ? (num(order.codAmount) ?? money.total) : 0;

  /*
   * RapidShyp wants a first name of 3–100 characters. "M. Aqeeb" split into
   * "M." and was refused, so initials take the next word with them ("M. Aqeeb"
   * as the first name), and a name still too short is completed from the rest.
   */
  const nameParts = String(order.shippingAddress.fullName || order.customerName || "").trim().split(/\s+/).filter(Boolean);
  let firstName = nameParts.shift() || "";
  while (firstName.replace(/[^\p{L}\p{M}]/gu, "").length < 3 && nameParts.length) firstName = `${firstName} ${nameParts.shift()}`;
  if (firstName.replace(/[^\p{L}\p{M}]/gu, "").length < 3) firstName = `${firstName} Customer`.trim();
  firstName = firstName.slice(0, 100);
  const lastName = nameParts.join(" ");
  const phone = String(order.shippingAddress.phone).replace(/^\+/, "");
  const email = emailOf(order);

  const address = {
    firstName,
    lastName,
    addressLine1: order.shippingAddress.addressLine1 || "",
    addressLine2: order.shippingAddress.addressLine2 || "",
    city: order.shippingAddress.city || "",
    state: order.shippingAddress.state || "",
    pinCode: order.shippingAddress.pincode,
    phone,
    email,
  };

  const lines = await resolveLines(db, items);
  // The package weight shared across every unit in it (grams, as RapidShyp takes item weights).
  const totalUnits = Math.max(1, lines.reduce((n, l) => n + (Number(l.units) || 1), 0));
  const unitWeightGrams = Math.max(1, Math.round((packageWeightInGrams / totalUnits) * 10) / 10);
  const orderedAt = num(order.createdAt) || num(order._creationTime) || Date.now();
  const names = await pickupNames(db);

  const payload: Record<string, unknown> = {
    // After a cancelled RapidShyp booking, a fresh id: RapidShyp keeps the old one.
    orderId: `${order.orderNumber || orderDoc.id}${Number(order.rapidshypAttempt) > 0 ? `-S${Number(order.rapidshypAttempt) + 1}` : ""}`,
    orderDate: new Date(orderedAt).toISOString().split("T")[0],
    pickupAddressName: names.pickup,
    storeName: names.store,
    billingIsShipping: true,
    shippingAddress: address,
    billingAddress: address,
    orderItems: lines.map(({ item, sku, units }) => {
      const price = num(item?.price) ?? 0;
      // Prices are GST-inclusive, so the tax component is price × 0.18/1.18.
      return {
        // A plain name on the label: "Magneto X SSD Enclosure" or "Godox wireless mic" on a parcel
        // invites theft on the way. SKU, price and HSN still say exactly what it is. Delhivery
        // builds its products_desc from these lines too.
        itemName: LABEL_ITEM_NAME,
        sku,
        units,
        unitPrice: price,
        tax: Number((price * (0.18 / 1.18)).toFixed(2)),
        hsn: "39269099",
        /*
         * Each line carries its share of the package, so the lines add up to
         * packageDetails. Left out, RapidShyp weighed the parcel from its own
         * catalogue of our SKUs (10×5×0.2 cm, ~300 g a skin) and ignored the
         * package: #4063, seven skins set at 300 g, went in as 2.15 kg.
         */
        productWeight: unitWeightGrams,
        productLength: avgLength,
        productBreadth: avgBreadth,
        productHeight: avgHeight,
      };
    }),
    paymentMethod,
    shippingCharges: money.shippingFee,
    totalDiscount: 0,
    ...(isCod ? { codValue } : {}),
    packageDetails: {
      packageLength: avgLength,
      packageBreadth: avgBreadth,
      packageHeight: avgHeight,
      packageWeight: packageWeightInGrams,
    },
  };

  return { orderRef, order, orderDoc, payload, pickup: names.pickup, computedPackage: computed };
}

/** The parcel's weight and size as worked out from its items, and the admin's override if any. */
export const getOrderPackage = onCall(async (data: any, context: any) => {
  await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");
  const { order, payload, computedPackage } = await buildOrderPayload(orderId);
  const p = (payload.packageDetails as any) || {};
  return {
    computed: computedPackage,
    override: (order as any).packageOverride || null,
    effective: { weightGrams: p.packageWeight, lengthCm: p.packageLength, breadthCm: p.packageBreadth, heightCm: p.packageHeight },
  };
});

export const createShipment = onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  await enforceDailyRateLimit({
    key: `createShipment_${uid}`,
    limit: Number(process.env.RAPIDSHYP_DAILY_LIMIT || 200),
  });

  const orderId = String(data?.orderId || "");
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");

  const config = getRapidShypConfig();
  const { orderRef, order, orderDoc, payload: shipmentPayload, pickup } = await buildOrderPayload(orderId);
  // Refuse rather than book a second consignment for one parcel.
  if (order.awbNumber) {
    throw new HttpsError("already-exists", `Shipment already created (AWB ${order.awbNumber})`);
  }
  // An unpaid checkout (CHK-…, pending or failed payment) is not an order to ship.
  if (order?.addOnTo) {
    throw new HttpsError("failed-precondition", `This is an add-on to order ${order.parentOrderNumber || order.addOnTo}: it goes in that parcel and takes its tracking, so it is not shipped on its own.`);
  }
  if (!isConfirmedOrder(order)) {
    throw new HttpsError("failed-precondition", "This order is not confirmed (unpaid or payment failed) — it cannot be shipped");
  }

  console.log("RapidShyp createShipment", {
    order: order.orderNumber || orderDoc.id,
    url: config.apiUrl,
    payload: shipmentPayload,
  });

  const response = await fetch(config.apiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "rapidshyp-token": config.apiKey },
    body: JSON.stringify(shipmentPayload),
  });

  if (!response.ok) {
    const body = await response.text();
    const message = describeError(response.status, body);
    console.error("RapidShyp createShipment failed", { status: response.status, body });
    throw new HttpsError("unavailable", message);
  }

  const result: any = await response.json();
  console.log("RapidShyp createShipment response", JSON.stringify(result));

  const refused = refusal(result, pickup);
  if (refused) {
    console.error("RapidShyp createShipment refused", JSON.stringify(result));
    throw new HttpsError("failed-precondition", refused);
  }

  const shipment = result?.shipment?.[0];
  if (!shipment) {
    throw new HttpsError("unavailable", `RapidShyp returned no shipment data: ${JSON.stringify(result)}`);
  }
  const awbNumber = shipment.awb;
  if (!awbNumber) {
    throw new HttpsError("unavailable", `RapidShyp returned no AWB number: ${JSON.stringify(shipment)}`);
  }

  const update: Record<string, unknown> = {
    awbNumber,
    trackingUrl: shipment.tracking_link || `https://app.rapidshyp.com/t/${awbNumber}`,
    shippingStatus: "Shipment Created",
    shippingProvider: "rapidshyp",
    updatedAt: Date.now(),
  };
  if (shipment.courierName) update.courierName = shipment.courierName;
  if (shipment.labelURL) update.labelUrl = shipment.labelURL;
  if (shipment.shipmentId) update.shipmentId = shipment.shipmentId;
  await orderRef.update(update);

  /*
   * The order moves too. This used to write `shippingStatus` and stop, so an
   * order with a printed label and a courier assigned still sat in Processing
   * — while cancelling that same shipment did move the status. The parcel is
   * not shipped yet (nobody has picked it up), so it becomes ready to ship,
   * and the courier's first scan turns it into shipped through the webhook.
   */
  const moved = await setOrderStatus(admin.firestore(), orderId, "ready_to_ship", {
    source: "shipment",
    actor: uid,
    reason: `AWB ${awbNumber}`,
  });
  if (moved.blocked) {
    console.warn("createShipment: status left as it was", { orderId, ...moved });
  }

  return {
    success: true,
    awbNumber,
    shipmentId: shipment.shipmentId,
    trackingUrl: update.trackingUrl,
    labelUrl: shipment.labelURL,
    courierName: shipment.courierName,
    message: "Shipment created successfully",
  };
});

/**
 * The order in RapidShyp, and nothing more.
 *
 * Some parcels want a person's eye: an odd address, a heavy box, a courier
 * chosen by hand. This books the order in the panel — no AWB, no courier, no
 * money spent — and leaves the admin to process it there. A shipment can
 * still be created from here afterwards; RapidShyp keys on the order id, so
 * the same order is not booked twice.
 */
export const createRapidshypOrder = onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  await enforceDailyRateLimit({
    key: `createRapidshypOrder_${uid}`,
    limit: Number(process.env.RAPIDSHYP_DAILY_LIMIT || 200),
  });

  const orderId = String(data?.orderId || "");
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");

  const config = getRapidShypConfig();
  const { orderRef, order, payload, pickup } = await buildOrderPayload(orderId);
  if (order.awbNumber) {
    throw new HttpsError("already-exists", `This parcel already has AWB ${order.awbNumber}`);
  }
  if (order.rapidshypOrderId) {
    throw new HttpsError("already-exists", `Already in RapidShyp as order ${order.rapidshypOrderId} — process it there`);
  }
  // An unpaid checkout (CHK-…, pending or failed payment) is not an order to ship.
  if (order?.addOnTo) {
    throw new HttpsError("failed-precondition", `This is an add-on to order ${order.parentOrderNumber || order.addOnTo}: it goes in that parcel and takes its tracking, so it is not shipped on its own.`);
  }
  if (!isConfirmedOrder(order)) {
    throw new HttpsError("failed-precondition", "This order is not confirmed (unpaid or payment failed) — it cannot be shipped");
  }

  console.log("RapidShyp createOrder", { order: payload.orderId, url: config.orderUrl, payload });
  const response = await fetch(config.orderUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", "rapidshyp-token": config.apiKey },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const body = await response.text();
    console.error("RapidShyp createOrder failed", { status: response.status, body });
    throw new HttpsError("unavailable", describeError(response.status, body));
  }

  const result: any = await response.json();
  console.log("RapidShyp createOrder response", JSON.stringify(result));
  const refused = refusal(result, pickup);
  if (refused) {
    console.error("RapidShyp createOrder refused", JSON.stringify(result));
    throw new HttpsError("failed-precondition", refused);
  }

  const rapidshypOrderId = String(result?.order_id || result?.orderId || payload.orderId);
  const update: Record<string, unknown> = {
    rapidshypOrderId,
    shippingProvider: "rapidshyp",
    shippingStatus: "Order created in RapidShyp",
    updatedAt: Date.now(),
  };
  // Some accounts assign a courier on order creation anyway; take the AWB if
  // one came back rather than leaving the order looking unshipped.
  const shipment = result?.shipment?.[0];
  if (shipment?.awb) {
    update.awbNumber = shipment.awb;
    update.trackingUrl = shipment.tracking_link || `https://app.rapidshyp.com/t/${shipment.awb}`;
    update.shippingStatus = "Shipment Created";
    if (shipment.courierName) update.courierName = shipment.courierName;
    if (shipment.labelURL) update.labelUrl = shipment.labelURL;
    if (shipment.shipmentId) update.shipmentId = shipment.shipmentId;
  }
  await orderRef.update(update);

  // An order booked with no courier is still in the workshop; only an AWB
  // means it is packed and waiting for a pickup.
  if (shipment?.awb) {
    await setOrderStatus(admin.firestore(), orderId, "ready_to_ship", {
      source: "shipment",
      actor: uid,
      reason: `AWB ${shipment.awb}`,
    });
  }

  return {
    success: true,
    rapidshypOrderId,
    awbNumber: shipment?.awb || null,
    message: shipment?.awb
      ? `Order created in RapidShyp · AWB ${shipment.awb}`
      : "Order created in RapidShyp — assign the courier there",
  };
});

/**
 * Cancels the courier booking behind an order's AWB, wherever it was made:
 * Delhivery Direct, Shipmozo, or RapidShyp. A RapidShyp cancel bumps
 * rapidshypAttempt, so the next booking goes in under a fresh order id
 * (#4104-S2) instead of the one RapidShyp still holds.
 */
async function cancelCourierBooking(order: any, orderRef: admin.firestore.DocumentReference) {
  if (order.shippingProvider === "delhivery") {
    await cancelDelhiveryWaybill(String(order.awbNumber));
  } else if (order.shippingProvider === "shipmozo") {
    const { cancelShipmozo } = await import("./shipmozo");
    await cancelShipmozo(order, orderRef);
  } else {
    const config = getRapidShypConfig();
    const base = config.apiUrl.replace(/\/rapidshyp\/apis\/v1\/wrapper\/?$/, "");
    const response = await fetch(`${base}/v1/external/orders/cancel/${order.awbNumber}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "rapidshyp-token": config.apiKey },
    });

    if (!response.ok) {
      const body = await response.text();
      console.error("RapidShyp cancelShipment failed", { status: response.status, body });
      throw new HttpsError("unavailable", describeError(response.status, body));
    }
    await orderRef.update({
      rapidshypAttempt: admin.firestore.FieldValue.increment(1),
      rapidshypOrderId: admin.firestore.FieldValue.delete(),
    });
  }
}

export const cancelShipment = onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");

  const db = admin.firestore();
  const orderRef = db.collection("orders").doc(orderId);
  const orderDoc = await orderRef.get();
  if (!orderDoc.exists) throw new HttpsError("not-found", "Order not found");

  const order = orderDoc.data()!;
  if (!order.awbNumber) throw new HttpsError("failed-precondition", "Order has no shipment to cancel");

  await cancelCourierBooking(order, orderRef);

  await orderRef.update({
    awbNumber: admin.firestore.FieldValue.delete(),
    trackingUrl: admin.firestore.FieldValue.delete(),
    courierName: admin.firestore.FieldValue.delete(),
    labelUrl: admin.firestore.FieldValue.delete(),
    shipmentId: admin.firestore.FieldValue.delete(),
    shippingProvider: admin.firestore.FieldValue.delete(),
    shippingStatus: "",
    updatedAt: Date.now(),
  });

  /*
   * Back to the workshop — but asked for, not asserted. This wrote
   * `status: "processing"` outright, which also reopened orders that had
   * already been delivered or cancelled. The graph refuses those and says so.
   */
  const moved = await setOrderStatus(db, orderId, "processing", {
    source: "shipment",
    actor: uid,
    reason: "Shipment cancelled",
  });

  return {
    success: true,
    message: moved.blocked
      ? `Shipment cancelled. The order is ${moved.from} and was left there.`
      : "Shipment cancelled successfully",
    orderNumber: order.orderNumber,
  };
});

/**
 * Admin › Order › Change courier: the same parcel goes out with another
 * courier. The case it was written for: an Amazon order given a manual
 * tracking ID that Amazon's courier never picked up, so it has to leave with
 * Delhivery, RapidShyp or Shipmozo instead.
 *
 * Not a reship (orderItems.ts reshipOrder): no new order and no stock taken,
 * because the piece on the shelf is the one already deducted. The old
 * shipment is cancelled where it was booked through an API (or only dropped,
 * when skipCancel says the courier will never act on it), kept in
 * shipmentHistory with its cost, and the order goes back to processing so
 * Compare & ship can book it. "shipped" is taken off statusNotified so the
 * customer is sent the new tracking when the new booking lands, unless
 * notifyCustomer is false.
 */
export const rebookShipment = onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  const reason = String(data?.reason || "").trim().slice(0, 300);
  const notify = data?.notifyCustomer !== false;
  const skipCancel = data?.skipCancel === true;
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");
  if (!reason) throw new HttpsError("invalid-argument", "Say why the courier is being changed");

  const db = admin.firestore();
  const orderRef = db.collection("orders").doc(orderId);
  const order = (await orderRef.get()).data() as any;
  if (!order) throw new HttpsError("not-found", "Order not found");
  const awb = String(order.awbNumber || "");
  const manual = String(order.manualTrackingNumber || "");
  if (!awb && !manual) throw new HttpsError("failed-precondition", "This order has no shipment to replace — book it with Compare & ship");
  const status = normalizeOrderStatus(order.status, order.paymentStatus, order);
  if (["delivered", "cancelled", "rto", "out_for_delivery"].includes(String(status))) {
    throw new HttpsError("failed-precondition", `The order is ${status} — the courier can't be changed now`);
  }

  const provider = String(order.shippingProvider || (awb ? "rapidshyp" : "manual"));
  const viaApi = !!awb && provider !== "manual";
  if (viaApi && !skipCancel) await cancelCourierBooking(order, orderRef);

  const now = Date.now();
  const del = admin.firestore.FieldValue.delete();
  await orderRef.update({
    shipmentHistory: admin.firestore.FieldValue.arrayUnion({
      at: now, by: uid, reason, provider,
      awb: awb || manual,
      courier: String(order.courierName || order.manualCourierCompany || ""),
      trackingUrl: String(order.trackingUrl || ""),
      ...(order.shippingCost != null ? { shippingCost: order.shippingCost } : {}),
      cancelledWithCourier: viaApi && !skipCancel,
    }),
    awbNumber: del, trackingUrl: del, courierName: del, labelUrl: del, shipmentId: del, shippingProvider: del,
    manualTrackingNumber: del, manualCourierCompany: del, manualTrackingUrl: del,
    shipmozoOrderId: del,
    // The new booking records its own cost (shippingCompare.ts onOrderAwbCost); the old one is in shipmentHistory.
    shippingCost: del, shippingCostCourier: del, shippingCostSource: del, shippingCostAt: del,
    shippingStatus: "",
    ...(viaApi && skipCancel && provider === "rapidshyp" ? { rapidshypAttempt: admin.firestore.FieldValue.increment(1), rapidshypOrderId: del } : {}),
    ...(notify ? { statusNotified: admin.firestore.FieldValue.arrayRemove("shipped", "out_for_delivery", "undelivered") } : {}),
    updatedAt: now,
  });

  // Back a step on purpose (shipped → processing is not an edge in the graph).
  await setOrderStatus(db, orderId, "processing", {
    source: "rebook", actor: uid, force: true, notify: false,
    reason: `Courier change from ${String(order.courierName || order.manualCourierCompany || provider)}: ${reason}`,
  });

  console.log("rebookShipment", { order: order.orderNumber, provider, awb: awb || manual, skipCancel, notify });
  return { ok: true, orderNumber: order.orderNumber, cancelledWithCourier: viaApi && !skipCancel };
});

/**
 * Pulls the shipping labels for a batch of orders as base64 PDFs.
 *
 * The fetch happens here rather than in the browser because the label lives on
 * a RapidShyp host that sends no CORS headers — the page can neither read the
 * bytes nor lay them out four-to-a-sheet.
 */
export const bulkFetchLabels = onCall(async (data: any, context: any) => {
  await requireAdmin(context);
  const orderIds: string[] = Array.isArray(data?.orderIds) ? data.orderIds : [];
  if (!orderIds.length) throw new HttpsError("invalid-argument", "No orders selected");
  if (orderIds.length > 100) throw new HttpsError("invalid-argument", "At most 100 labels at a time");

  const db = admin.firestore();
  const labels: any[] = [];
  const errors: any[] = [];

  const docs = await db.getAll(...orderIds.map((id) => db.collection("orders").doc(id)));
  for (const snap of docs) {
    const order: any = snap.exists ? snap.data() : null;
    const label = String(order?.orderNumber || order?.failedOrderNumber || "Pending");
    if (!order) { errors.push({ orderId: snap.id, orderNumber: label, error: "Order not found" }); continue; }
    // Amazon's label is printed as it came, never laid out with the rest (isAmazonCourier).
    const { isAmazonCourier } = await import("./shipmozo");
    const asIs = isAmazonCourier(String(order.courierName || ""));
    // Shipmozo sends its label as a PNG, not a PDF link; the page lays it out like the rest.
    if (order.shippingProvider === "shipmozo" && order.awbNumber) {
      try {
        const { shipmozoLabelData } = await import("./shipmozo");
        const dataUrl = await shipmozoLabelData(String(order.awbNumber), String(order.courierName || ""));
        const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
        // Amazon's is a PDF: a 4×6 label in the corner of an A4 page.
        labels.push({ orderId: snap.id, orderNumber: label, ...(dataUrl.startsWith("data:application/pdf") ? { pdfBase64: base64, a4Corner: true } : { pngBase64: base64 }), asIs });
      } catch (e: any) {
        errors.push({ orderId: snap.id, orderNumber: label, error: e?.message || "Shipmozo label failed" });
      }
      continue;
    }
    // Delhivery's label links expire, so a Delhivery parcel's is asked for afresh.
    const labelUrl = order.shippingProvider === "delhivery" && order.awbNumber
      ? await delhiveryLabelLink(String(order.awbNumber)).catch(() => null) || order.labelUrl
      : order.labelUrl;
    if (!labelUrl) { errors.push({ orderId: snap.id, orderNumber: label, error: "No label URL found" }); continue; }
    try {
      const res = await fetch(String(labelUrl), { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.byteLength) throw new Error("Empty PDF file");
      labels.push({ orderId: snap.id, orderNumber: label, pdfBase64: buf.toString("base64"), asIs });
    } catch (e: any) {
      errors.push({ orderId: snap.id, orderNumber: label, error: e?.message || "Fetch failed" });
    }
  }

  return { success: errors.length === 0, labels, errors };
});

/**
 * Tracking typed in by hand, for a parcel that went by some other courier.
 *
 * This lived in the browser shim and decided the status itself:
 *
 *     const statusUpdated = current === 'processing' || current === 'pending_payment';
 *
 * Two faults in one line. `pending_payment` meant an order nobody had paid for
 * could be marked shipped, and the list left out "pending" — the value the
 * live checkout actually writes — so the same button moved some orders and
 * silently ignored others, depending on which generation of checkout had
 * written them. Both disappear by asking setOrderStatus instead: it normalises
 * the stored value first, and the graph has no edge from pending_payment to
 * shipped.
 */
export const saveManualTracking = onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  const trackingNumber = String(data?.trackingNumber || "").trim();
  const courierCompany = String(data?.courierCompany || "").trim();
  /*
   * The courier's own tracking page.
   *
   * A courier RapidShyp did not book has no API here, so there is no scan
   * history this site can show — the only way a customer follows the parcel
   * is the courier's tracking page. The dialog that took this link only
   * appeared for RapidShyp shipments (it lives behind "has an AWB"), so a
   * manual shipment had nowhere to put one, and the customer's order page
   * had nothing to link to.
   */
  const rawUrl = String(data?.trackingUrl || "").trim();
  const trackingUrl = rawUrl && !/^https?:\/\//i.test(rawUrl) ? `https://${rawUrl}` : rawUrl;
  if (trackingUrl) {
    try { new URL(trackingUrl); } catch { throw new HttpsError("invalid-argument", "That tracking link is not a valid URL"); }
  }

  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");
  if (!trackingNumber) throw new HttpsError("invalid-argument", "Tracking number is required");
  if (!courierCompany) throw new HttpsError("invalid-argument", "Courier company is required");

  const db = admin.firestore();
  const ref = db.collection("orders").doc(orderId);
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "Order not found");

  await ref.update({
    manualTrackingNumber: trackingNumber,
    manualCourierCompany: courierCompany,
    // The same field a RapidShyp shipment fills, so the customer's order page
    // and /track show the link without knowing which kind of shipment it is.
    ...(trackingUrl ? { trackingUrl, manualTrackingUrl: trackingUrl } : {}),
    shippingStatus: `Shipped via ${courierCompany}`,
    shippingProvider: "manual",
    updatedAt: Date.now(),
  });

  const moved = await setOrderStatus(db, orderId, "shipped", {
    source: "manual-tracking",
    actor: uid,
    reason: `${courierCompany} ${trackingNumber}`,
  });

  return {
    success: true,
    statusUpdated: moved.changed,
    status: moved.to || moved.from,
    message: moved.changed
      ? "Manual tracking saved — the order is now shipped and the customer has been told."
      : moved.blocked
        ? `Manual tracking saved. The order is ${moved.from}, so its status was left alone.`
        : "Manual tracking saved.",
  };
});
