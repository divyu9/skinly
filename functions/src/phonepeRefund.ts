import * as functionsV1 from "firebase-functions/v1";
import { HttpsError } from "firebase-functions/v1/https";
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { getPhonePeConfig, generateXVerify } from "./phonepe";

/**
 * Refund a PhonePe payment back to where it came from — the customer's UPI,
 * card or bank — from the order page in the admin.
 *
 * Before this the only refund on the site was to the Skinly wallet, and a
 * refund to the bank meant logging in to the PhonePe dashboard, finding the
 * transaction by hand and coming back to note it. Now:
 *
 *   adminPhonePeRefund        asks PhonePe for the refund (v1 /pg/v1/refund)
 *   adminPhonePeRefundStatus  asks PhonePe where it has got to
 *   paymentCallback           PhonePe's own word when it settles (phonepe.ts
 *                             hands refund ids to applyRefundResult below)
 *
 * Every refund is a document in phonepeRefunds/<refund id>, and a short copy
 * of it sits on the order (phonepeRefunds[]) so the order page shows it
 * without reading another collection. The order also keeps
 *   phonepeRefundReservedPaise  asked for and not failed (the cap check)
 *   phonepeRefundedPaise        confirmed by PhonePe
 * so two clicks, or two admins, can never refund more than was paid.
 */

type RefundState = "CREATED" | "PENDING" | "COMPLETED" | "FAILED";
const TERMINAL = new Set<RefundState>(["COMPLETED", "FAILED"]);
const COLL = "phonepeRefunds";

const callbackUrl = () => process.env.CALLBACK_FN_URL
  || `https://us-central1-${process.env.GCLOUD_PROJECT || "skinly-3003b"}.cloudfunctions.net/paymentCallback`;

/** PhonePe's answer, in our four words. */
function readState(state: unknown, code: unknown, ageMs: number): RefundState {
  const s = String(state || "").toUpperCase();
  const c = String(code || "").toUpperCase();
  if (s === "COMPLETED" || c === "PAYMENT_SUCCESS") return "COMPLETED";
  if (s === "FAILED" || c === "PAYMENT_ERROR" || c === "PAYMENT_DECLINED") return "FAILED";
  // A refund PhonePe has never heard of did not happen — but give it a few
  // minutes first, in case the request is still on its way in.
  if (c === "TRANSACTION_NOT_FOUND" && ageMs > 10 * 60 * 1000) return "FAILED";
  return "PENDING";
}

/**
 * Moves one refund to a new state, and the order with it, in a transaction.
 * A settled refund stays settled: PhonePe retries its callbacks, and the
 * status check may land after the callback.
 */
async function moveRefund(
  refundId: string,
  next: RefundState,
  info: { code?: unknown; message?: unknown; providerRefId?: unknown; via: string }
): Promise<{ state: RefundState; amountPaise: number; orderId: string } | null> {
  const db = admin.firestore();
  const refundRef = db.collection(COLL).doc(refundId);
  return db.runTransaction(async (tx) => {
    const rSnap = await tx.get(refundRef);
    if (!rSnap.exists) return null;
    const r = rSnap.data() as any;
    const orderRef = db.collection("orders").doc(String(r.orderId));
    const oSnap = await tx.get(orderRef);
    const amountPaise = Number(r.amountPaise) || 0;
    if (TERMINAL.has(r.state) || (r.state === next && next === "PENDING")) {
      return { state: r.state as RefundState, amountPaise, orderId: String(r.orderId) };
    }
    const now = Date.now();
    const extra = {
      ...(info.code ? { code: String(info.code) } : {}),
      ...(info.message ? { message: String(info.message).slice(0, 300) } : {}),
      ...(info.providerRefId ? { providerRefId: String(info.providerRefId) } : {}),
    };
    tx.update(refundRef, {
      state: next, updatedAt: now, lastVia: info.via, ...extra,
      ...(TERMINAL.has(next) ? { settledAt: now } : {}),
    });
    if (oSnap.exists) {
      const o = oSnap.data() as any;
      const list: any[] = Array.isArray(o.phonepeRefunds) ? o.phonepeRefunds : [];
      const update: Record<string, any> = {
        phonepeRefunds: list.map((x) => (x?.id === refundId
          ? { ...x, state: next, updatedAt: now, ...(info.code ? { code: String(info.code) } : {}), ...(info.message ? { message: String(info.message).slice(0, 200) } : {}) }
          : x)),
        updatedAt: now,
      };
      if (next === "FAILED") {
        update.phonepeRefundReservedPaise = Math.max(0, (Number(o.phonepeRefundReservedPaise) || 0) - amountPaise);
      }
      if (next === "COMPLETED") {
        update.phonepeRefundedPaise = (Number(o.phonepeRefundedPaise) || 0) + amountPaise;
      }
      tx.update(orderRef, update);
    }
    return { state: next, amountPaise, orderId: String(r.orderId) };
  });
}

/**
 * Called by paymentCallback for every signed PhonePe callback. Returns true
 * when the id was one of our refunds (and has been dealt with), false when it
 * is an ordinary payment and the caller should carry on.
 */
export async function applyRefundResult(
  id: string, state: unknown, code: unknown, d: any, via: string
): Promise<boolean> {
  if (!id) return false;
  const snap = await admin.firestore().collection(COLL).doc(id).get();
  if (!snap.exists) return false;
  const age = Date.now() - (Number(snap.get("createdAt")) || Date.now());
  const moved = await moveRefund(id, readState(state, code, age), {
    code: d?.responseCode || code, providerRefId: d?.transactionId, via,
  });
  console.log("PhonePe refund result", { refundId: id, state, code, now: moved?.state });
  return true;
}

/** GET /pg/v1/status for a refund id, and apply what it says. */
async function checkRefund(refundId: string, createdAt: number) {
  const config = getPhonePeConfig();
  const endpoint = `/pg/v1/status/${config.merchantId}/${refundId}`;
  const sha = crypto.createHash("sha256").update(endpoint + config.saltKey).digest("hex");
  const fetch = require("node-fetch");
  const res = await fetch(`${config.v1BaseUrl}${endpoint}`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-MERCHANT-ID": config.merchantId,
      "X-VERIFY": `${sha}###${config.saltIndex}`,
      accept: "application/json",
    },
  });
  const body: any = await res.json().catch(() => ({}));
  const next = readState(body?.data?.state, body?.code, Date.now() - createdAt);
  return moveRefund(refundId, next, {
    code: body?.data?.responseCode || body?.code,
    message: body?.message,
    providerRefId: body?.data?.transactionId,
    via: "status-check",
  });
}

const inr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export const adminPhonePeRefund = functionsV1.runWith({ timeoutSeconds: 60 }).https.onCall(async (data: any, context: any) => {
  const { requireAdmin } = await import("./auth");
  const { uid } = await requireAdmin(context);
  const orderId = String(data?.orderId || "");
  const amountPaise = Math.round(Number(data?.amount) * 100);
  const reason = String(data?.reason || "").slice(0, 200);
  if (!orderId) throw new HttpsError("invalid-argument", "Missing orderId");
  if (!Number.isFinite(amountPaise) || amountPaise < 100) {
    throw new HttpsError("invalid-argument", "Refund must be at least ₹1");
  }

  const db = admin.firestore();
  const orderRef = db.collection("orders").doc(orderId);

  // Reserve the amount first, in a transaction, so the cap holds against a
  // double click; the request to PhonePe happens after.
  const made = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new HttpsError("not-found", "Order not found");
    const o = snap.data() as any;
    if (o.paymentStatus !== "success" || !o.paymentTransactionId || String(o.paymentMethod || "").toLowerCase() === "cod") {
      throw new HttpsError("failed-precondition", "This order has no successful PhonePe payment to refund");
    }
    const paid = Number(o.paymentAmountPaise) || Math.round(Number(o.amountPayable ?? o.total) * 100);
    const reserved = Number(o.phonepeRefundReservedPaise) || 0;
    const left = paid - reserved;
    if (amountPaise > left) {
      throw new HttpsError("invalid-argument", left > 0
        ? `Only ${inr(left)} of this payment is left to refund`
        : "This payment has already been refunded in full");
    }
    const ref = String(o.orderNumber || orderId.slice(-8)).replace(/[^A-Za-z0-9]/g, "");
    const refundId = `RF${ref}${Date.now().toString().slice(-7)}`.slice(0, 34);
    const now = Date.now();
    tx.set(db.collection(COLL).doc(refundId), {
      orderId, orderNumber: o.orderNumber || null,
      originalTransactionId: String(o.paymentTransactionId),
      amountPaise, reason, state: "CREATED", createdAt: now, createdBy: uid, updatedAt: now,
    });
    tx.update(orderRef, {
      phonepeRefundReservedPaise: reserved + amountPaise,
      phonepeRefunds: admin.firestore.FieldValue.arrayUnion({
        id: refundId, amountPaise, reason, state: "CREATED", at: now, by: uid,
      }),
      updatedAt: now,
    });
    return { refundId, originalTransactionId: String(o.paymentTransactionId), merchantUserId: String(o.ownerUid || o.userId || "SKINLY_ADMIN").slice(0, 36), createdAt: now };
  });

  const config = getPhonePeConfig();
  const payload = {
    merchantId: config.merchantId,
    merchantUserId: made.merchantUserId,
    originalTransactionId: made.originalTransactionId,
    merchantTransactionId: made.refundId,
    amount: amountPaise,
    callbackUrl: callbackUrl(),
  };
  const base64 = Buffer.from(JSON.stringify(payload)).toString("base64");
  const endpoint = "/pg/v1/refund";

  let body: any = null;
  try {
    const fetch = require("node-fetch");
    const res = await fetch(`${config.v1BaseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-VERIFY": generateXVerify(base64, endpoint, config.saltKey, config.saltIndex),
        accept: "application/json",
      },
      body: JSON.stringify({ request: base64 }),
    });
    body = await res.json().catch(() => null);
    console.log("PhonePe refund requested", { refundId: made.refundId, orderId, amountPaise, http: res.status, code: body?.code, success: body?.success });
  } catch (e: any) {
    // We do not know whether PhonePe got it. Leave it pending; "Check status"
    // or PhonePe's callback will settle it, and the amount stays reserved.
    console.error("PhonePe refund request did not complete", { refundId: made.refundId, error: e?.message || e });
    await moveRefund(made.refundId, "PENDING", { message: "No answer from PhonePe — check status in a minute", via: "request" });
    return { refundId: made.refundId, state: "PENDING", message: "PhonePe did not answer. Check status in a minute." };
  }

  if (!body || body.success !== true) {
    // A clear no from PhonePe: nothing was refunded, so release the amount.
    const msg = `${body?.code || "ERROR"}: ${body?.message || "PhonePe refused the refund"}`;
    await moveRefund(made.refundId, "FAILED", { code: body?.code, message: body?.message, via: "request" });
    return { refundId: made.refundId, state: "FAILED", message: msg };
  }

  const moved = await moveRefund(made.refundId, readState(body?.data?.state, body?.code, 0), {
    code: body?.data?.responseCode || body?.code,
    message: body?.message,
    providerRefId: body?.data?.transactionId,
    via: "request",
  });
  const state = moved?.state || "PENDING";
  return {
    refundId: made.refundId,
    state,
    message: state === "COMPLETED"
      ? `${inr(amountPaise)} refunded by PhonePe`
      : `PhonePe accepted the refund of ${inr(amountPaise)} — waiting for the bank to confirm`,
  };
});

export const adminPhonePeRefundStatus = functionsV1.https.onCall(async (data: any, context: any) => {
  const { requireAdmin } = await import("./auth");
  await requireAdmin(context);
  const refundId = String(data?.refundId || "");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(refundId)) throw new HttpsError("invalid-argument", "Bad refund id");
  const snap = await admin.firestore().collection(COLL).doc(refundId).get();
  if (!snap.exists) throw new HttpsError("not-found", "Refund not found");
  const r = snap.data() as any;
  if (TERMINAL.has(r.state)) return { refundId, state: r.state, message: r.message || "" };
  const moved = await checkRefund(refundId, Number(r.createdAt) || Date.now());
  return { refundId, state: moved?.state || r.state, message: "" };
});
