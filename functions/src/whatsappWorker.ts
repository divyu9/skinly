import * as functionsV1 from "firebase-functions/v1";
import { onCall, HttpsError } from "firebase-functions/v1/https";
import * as admin from "firebase-admin";
import { requireAdmin } from "./auth";
import { marketingAllowed } from "./contacts";
import { enforceDailyRateLimit } from "./rate-limit";
import { sendBackendwala, backendwalaStatus, backendwalaReady } from "./backendwala";

const MARKETING_USECASES = new Set(["abandoned_cart", "back_in_stock", "review_request"]);
const NEEDS_OPT_IN = new Set(["abandoned_cart"]);

const SITE = (process.env.SITE_URL || "https://goskinly.com").replace(/\/+$/, "");

/** The full link a message's dynamic URL button opens (docs/whatsapp-templates.md). */
function buttonUrlFor(usecaseKey: string, v: Record<string, any>): string {
  switch (usecaseKey) {
    case "order_dispatched": return String(v.order_link || "");
    case "order_delivered":
    case "review_request": return String(v.review_link || "");
    case "payment_failed": return String(v.pay_link || "");
    case "back_in_stock": return String(v.product_url || "");
    case "abandoned_cart": return v.cart_code ? `${SITE}/c/${v.cart_code}` : "";
    case "model_added":
      return v.brand_name && v.model_name
        ? `${SITE}/products?${new URLSearchParams({ brand: String(v.brand_name), model: String(v.model_name), utm_source: "whatsapp", utm_medium: "model_added" })}`
        : "";
    default: return String(v.button_url || "");
  }
}

/**
 * Drains whatsappQueue through Backendwala (backendwala.ts).
 *
 * A row is claimed inside a transaction before the request goes out, so a
 * failure mid-send costs one message rather than re-sending it every run.
 */
const MAX_PER_RUN = 40;
const MAX_ATTEMPTS = 3;

const isSendableStatus = (s: string) => s === "pending" || s === "queued";
/*
 * A row is claimed ("processing") before its send. If the run dies in between
 * — a deploy replacing the function, a timeout — nothing ever put it back, and
 * the worker only picks up pending rows: two messages sat "processing" for
 * days. A claim older than this is taken as abandoned and tried again (still
 * within MAX_ATTEMPTS, so a message that kills the run can't loop forever).
 */
const STALE_CLAIM_MS = 10 * 60 * 1000;
const isStaleClaim = (row: any) => row.status === "processing" && Date.now() - Number(row.lastAttemptAt || 0) > STALE_CLAIM_MS;

/** Claims one queue row, or returns null if another run already has it. */
const claim = async (queueId: string): Promise<any | null> => {
  const db = admin.firestore();
  const ref = db.collection("whatsappQueue").doc(queueId);
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const row = snap.data() as any;

      if (!isSendableStatus(row.status) && !isStaleClaim(row)) return null;
      if (Number(row.attempts || 0) >= MAX_ATTEMPTS) {
        tx.update(ref, { status: "failed", failureReason: "attempt limit reached" });
        // Shown on the message too, so the log says Failed (with Retry) instead of sitting at Pending.
        if (row.messageId) {
          tx.update(db.collection("whatsappMessages").doc(String(row.messageId)), {
            status: "failed", failureReason: `Tried ${MAX_ATTEMPTS} times without success — press Retry.${row.failureReason ? ` Last reason: ${row.failureReason}` : ""}`,
          });
        }
        return null;
      }

      tx.update(ref, {
        status: "processing",
        attempts: Number(row.attempts || 0) + 1,
        lastAttemptAt: Date.now(),
      });
      return { ...row, _id: queueId };
    });
  } catch (err) {
    console.error(`claim failed for queue row ${queueId}:`, err);
    return null;
  }
};

/*
 * What each message sends is set per card on Admin › WhatsApp (whatsappUsecases):
 *   templateName  the approved Meta template in Backendwala (e.g. skinly_order_confirmed)
 *   variables     the message's values in the template's {{1}}, {{2}}… order (the registry's vars)
 *   photo         the template was approved with a photo header
 * A card saved before 13 Dec 2026 has none of these; the defaults below cover it.
 */
const DEFAULT_TEMPLATE: Record<string, string> = { order_received: "skinly_order_confirmed", model_added: "skinly_model_added2" };
export const defaultTemplateFor = (usecaseKey: string) =>
  DEFAULT_TEMPLATE[usecaseKey] || (usecaseKey.startsWith("skinly_") ? usecaseKey : `skinly_${usecaseKey}`);
/** Usecases whose templates were approved with a photo header (Meta refuses them without one). */
const PHOTO_DEFAULT = new Set(["order_received", "order_delivered", "order_dispatched", "abandoned_cart", "back_in_stock"]);
/** Usecases whose URL button ends in {{1}}: the button's fixed start, so the rest of the app's link fills {{1}}. */
const BUTTON_BASE: Record<string, string> = {
  order_dispatched: "https://goskinly.com/orders/",
  payment_failed: "https://goskinly.com/pay/",
  abandoned_cart: "https://goskinly.com/c/",
  back_in_stock: "https://goskinly.com/products/",
  review_request: "https://goskinly.com/review/",
};

const sendOne = async (queueRow: any, opts: { ignoreSwitch?: boolean } = {}): Promise<boolean> => {
  const db = admin.firestore();
  const queueRef = db.collection("whatsappQueue").doc(queueRow._id);

  const messageId = queueRow.messageId;
  const msgSnap = messageId ? await db.collection("whatsappMessages").doc(messageId).get() : null;
  if (!msgSnap?.exists) {
    await queueRef.update({ status: "failed", failureReason: "message not found" });
    return false;
  }
  const msg = msgSnap.data() as any;

  // Respect the per-usecase switch at send time, so turning one off takes
  // effect immediately for anything already queued.
  const uc = await db.collection("whatsappUsecases").where("usecaseKey", "==", msg.usecaseKey).limit(1).get();
  if (uc.empty || (!opts.ignoreSwitch && uc.docs[0].data().enabled !== true)) {
    await queueRef.update({ status: "skipped", failureReason: "usecase disabled" });
    await msgSnap.ref.update({ status: "skipped" });
    return false;
  }
  const ucd = uc.docs[0].data() as any;
  if (!backendwalaReady()) throw new Error("BACKENDWALA_API_KEY is not in functions/.env (portal › Developers › live key)");

  const phone = String(msg.recipientPhone || "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(phone)) {
    await queueRef.update({ status: "failed", failureReason: "invalid phone" });
    await msgSnap.ref.update({ status: "failed" });
    return false;
  }

  /*
   * Marketing permission (contacts/{phone}, Admin › Contacts). An order
   * message is not permission for offers (Meta policy, India's DPDP Act):
   * the abandoned-cart nudge needs the customer's opt-in; back in stock (they
   * asked for it) and the review request (about their own order) go unless
   * they said STOP. Order and shipping messages are never held back.
   */
  if (!msg.test && MARKETING_USECASES.has(msg.usecaseKey)) {
    const allowed = await marketingAllowed(phone, NEEDS_OPT_IN.has(msg.usecaseKey));
    if (!allowed) {
      await queueRef.update({ status: "skipped", failureReason: "no marketing permission (not opted in, or said STOP)" });
      await msgSnap.ref.update({ status: "skipped", failureReason: "no marketing permission" });
      return false;
    }
  }

  const usecaseKey = String(msg.usecaseKey || "");
  // A card saved on the new page carries `variables`; before that, templateName was the previous provider's name.
  const template = (Array.isArray(ucd.variables) && String(ucd.templateName || "").trim()) || defaultTemplateFor(usecaseKey);
  // Values go by position, in the order the template declares them.
  let order: string[] = Array.isArray(ucd.variables) ? ucd.variables.map(String) : [];
  let legacyPhoto: boolean | undefined;
  if (!order.length && ucd.providerTemplateId) {
    // A card not saved since the move: its old template row still holds the order.
    const rows = await db.collection("whatsappTemplates").where("providerTemplateId", "==", String(ucd.providerTemplateId)).get();
    const row = (rows.docs.find((d) => (d.data() as any).provider === "fast2sms") || rows.docs[0])?.data() as any;
    order = Array.isArray(row?.variables) ? row.variables.map(String) : [];
    if (row) legacyPhoto = row.headerType === "image";
  }
  const v = msg.variables || {};
  const params = order.map((name) => (v[name] === undefined || v[name] === null ? "" : String(v[name])));
  const photo = typeof ucd.photo === "boolean" ? ucd.photo : legacyPhoto ?? PHOTO_DEFAULT.has(usecaseKey);
  const headerImage = photo ? String(v.header_image || "https://goskinly.com/og-default.jpg") : "";

  let buttons: string[] | undefined;
  const base = BUTTON_BASE[usecaseKey];
  if (base) {
    // www.goskinly.com and goskinly.com are one site; the templates were approved without the www.
    const noWww = (u: string) => u.replace(/^(https?:\/\/)www\./i, "$1");
    const full = noWww(buttonUrlFor(usecaseKey, v));
    if (!full || !full.startsWith(base)) {
      const why = `button link ${full ? "does not start with " + base : "missing"}`;
      await queueRef.update({ status: "failed", failureReason: why });
      await msgSnap.ref.update({ status: "failed", provider: "backendwala", failureReason: why });
      return false;
    }
    buttons = [full.slice(base.length)];
  }

  /*
   * The key stops a double send when a run dies before saving its result. A
   * Retry of a message the portal had taken (Meta failed it later) needs a new
   * key, or the portal returns the old result and sends nothing.
   */
  const lastId = String(msg.providerMessageId || "");
  const idempotencyKey = lastId ? `${messageId}:${lastId.slice(-40)}` : String(messageId);
  const r = await sendBackendwala({ to: phone, template, language: String(ucd.language || "en"), params, headerImage, buttons, clientRef: String(messageId), idempotencyKey });
  if (!r.ok) {
    r.reason = explainMetaError(r.reason);
    console.error("backendwala send failed:", { status: r.status, reason: r.reason });
    // 402 wallet low, 429 / 5xx busy, Meta's temporary faults: try again on a later run. Anything else is the message itself and stops.
    await queueRef.update({ status: r.retry ? "pending" : "failed", failureReason: r.reason });
    await msgSnap.ref.update({ status: "failed", provider: "backendwala", providerTemplateName: template, failureReason: r.reason, providerResponse: r.text.slice(0, 500) });
    return false;
  }
  await queueRef.update({ status: "sent", sentAt: Date.now(), failureReason: admin.firestore.FieldValue.delete() });
  await msgSnap.ref.update({
    status: "sent", sentAt: Date.now(), provider: "backendwala", providerResponse: r.text.slice(0, 500),
    providerTemplateName: template, sentParams: Object.fromEntries(params.map((p, i) => [String(i + 1), p])),
    providerMessageId: r.id, failureReason: admin.firestore.FieldValue.delete(), ...(headerImage ? { headerImage } : {}),
  });
  return true;
};

const drainQueue = async (): Promise<{ sent: number; claimed: number }> => {
  const db = admin.firestore();
  const due = await db.collection("whatsappQueue")
    .where("status", "in", ["pending", "queued", "processing"])
    .limit(MAX_PER_RUN)
    .get();

  let sent = 0;
  let claimed = 0;
  for (const d of due.docs) {
    const row = await claim(d.id);
    if (!row) continue;
    claimed++;

    try {
      await enforceDailyRateLimit({
        key: "whatsappSends",
        limit: Number(process.env.WHATSAPP_DAILY_LIMIT || 500),
      });
    } catch {
      console.warn("daily WhatsApp cap reached; stopping this pass");
      await db.collection("whatsappQueue").doc(d.id).update({ status: "pending" });
      break;
    }

    // An error mid-send puts the row back with the reason, never leaves it claimed.
    try {
      if (await sendOne(row)) sent++;
    } catch (e: any) {
      console.error("whatsapp send threw:", { queueId: row._id, error: e?.message || e });
      await db.collection("whatsappQueue").doc(row._id).update({ status: "pending", failureReason: String(e?.message || e).slice(0, 300) }).catch(() => undefined);
    }
  }
  return { sent, claimed };
};

export const whatsappQueueWorker = functionsV1.pubsub
  .schedule("every 5 minutes")
  .timeZone("Asia/Kolkata")
  .onRun(async () => {
    const result = await drainQueue();
    if (result.claimed) console.log("whatsapp worker:", result);
    return null;
  });

/** Runs the same pass on demand from the dashboard. */
export const triggerWhatsAppWorker = onCall(async (_data: any, context: any) => {
  await requireAdmin(context);
  return drainQueue();
});

/**
 * Admin › WhatsApp › Test: one message for a usecase, to the admin's own
 * number (or the one given), sent now through the same path as real ones —
 * template name, values in order, photo header, button — and Backendwala's
 * answer returned, so a wrong name or variable count shows on the spot.
 */
export const testWhatsAppTemplate = onCall(async (data: any, context: any) => {
  await requireAdmin(context);
  const usecaseKey = String(data?.usecaseKey || "");
  if (!usecaseKey) throw new HttpsError("invalid-argument", "usecaseKey is required");
  await enforceDailyRateLimit({ key: "whatsappTests", limit: 40 });

  const db = admin.firestore();
  const uc = await db.collection("whatsappUsecases").where("usecaseKey", "==", usecaseKey).limit(1).get();
  if (uc.empty) throw new HttpsError("not-found", "Usecase not found");

  let phone = String(data?.phone || "").replace(/\D/g, "").slice(-10);
  if (!phone) {
    const cfg = await db.doc("whatsappSettings/adminNotifications").get();
    phone = String((cfg.data() as any)?.adminPhone || "").replace(/\D/g, "").slice(-10);
  }
  if (!/^[6-9]\d{9}$/.test(phone)) throw new HttpsError("failed-precondition", "Set the admin WhatsApp number first");

  const variables: Record<string, string> = {};
  for (const [k, v] of Object.entries(data?.variables || {})) variables[String(k)] = String(v).slice(0, 500);
  const msg = await db.collection("whatsappMessages").add({
    usecaseKey, recipientPhone: phone, variables, status: "pending", test: true, createdAt: Date.now(),
  });
  const q = await db.collection("whatsappQueue").add({
    messageId: msg.id, status: "pending", attempts: 0, scheduledFor: Date.now(), createdAt: Date.now(),
  });

  // Sent regardless of the on/off switch: testing is how you decide to switch it on.
  const row = await claim(q.id);
  if (row) await sendOne(row, { ignoreSwitch: true });
  const after = (await msg.get()).data() as any;
  // A failed test is not retried by the cron: the admin is watching and will press again.
  if (after?.status !== "sent") await q.update({ status: "failed" });
  return { status: after?.status, response: String(after?.providerResponse || after?.failureReason || "").slice(0, 500), phone };
});

// ── Delivery reports ────────────────────────────────────────────────────────

/** Meta's error codes a shop owner actually meets, in plain words. */
const META_ERRORS: Record<string, string> = {
  "131000": "A temporary fault on Meta's side, not ours. Press Retry if it isn't sent in 15 minutes.",
  "131016": "WhatsApp was briefly unavailable. Press Retry if it isn't sent in 15 minutes.",
  "131049": "Meta held this marketing message back (it limits how many marketing messages one person gets). Not a fault on our side; try again in a day or two.",
  "131050": "The customer chose to stop marketing messages from us.",
  "131026": "This number can't receive it (not on WhatsApp, old app, or hasn't accepted the latest WhatsApp terms).",
  "131047": "More than 24 hours since the customer's last message, so only a template can be sent.",
  "131056": "Too many messages to this number too quickly; it will go through later.",
  "132012": "The message didn't match the approved template (photo header or variables).",
  "132001": "Template not found or not approved yet.",
  "131051": "Unsupported message type.",
  "130472": "Meta is running an experiment and held this marketing message back for this user.",
  "131031": "The WhatsApp business account is restricted.",
};
/** Meta's reason in plain words when the text carries one of its codes ("(#132012) …", "Error: 131049"). */
function explainMetaError(text: string): string {
  const desc = String(text || "").trim();
  if (!desc) return "";
  const code = /(?:Error:\s*|#|\b)(13\d{4})\b/.exec(desc)?.[1] || "";
  const plain = code ? META_ERRORS[code] : "";
  return plain ? `${plain} (Meta ${code})` : desc.slice(0, 200);
}

/**
 * Asks Backendwala how each message of the last three days ended up
 * (GET /v1/messages/{id}): delivered / read / failed with Meta's reason in
 * plain words. "sent" in our log only means the portal took it.
 */
async function syncDelivery(): Promise<{ updated: number; checked: number }> {
  if (!backendwalaReady()) return { updated: 0, checked: 0 };
  const db = admin.firestore();
  const since = Date.now() - 3 * 86400_000;
  // One range on one field (no composite index); the rest is filtered here.
  const snap = await db.collection("whatsappMessages").where("sentAt", ">=", since).orderBy("sentAt", "desc").limit(400).get();
  const open = snap.docs.filter((d) => {
    const m = d.data() as any;
    return m.provider === "backendwala" && m.providerMessageId && (m.status === "sent" || m.status === "delivered");
  });
  let updated = 0;
  for (let i = 0; i < open.length; i += 10) {
    await Promise.all(open.slice(i, i + 10).map(async (d) => {
      const m = d.data() as any;
      const s = await backendwalaStatus(String(m.providerMessageId));
      if (!s) return;
      const status = ["delivered", "read", "failed"].includes(s.status) ? s.status : "";
      if (!status || status === m.status) return;
      const patch: any = { status, deliveryCheckedAt: Date.now() };
      if (status === "delivered") patch.deliveredAt = s.deliveredAt || Date.now();
      if (status === "read") { patch.readAt = s.readAt || Date.now(); patch.deliveredAt = m.deliveredAt || s.deliveredAt || patch.readAt; }
      if (status === "failed") { patch.failedAt = Date.now(); patch.failureReason = explainMetaError(s.error || "") || "Failed at Meta"; }
      await d.ref.update(patch);
      updated++;
    }));
  }
  return { updated, checked: open.length };
}

/** Every 15 minutes, so the Messages page shows delivered / failed without anyone asking. */
export const whatsappDeliverySync = functionsV1.pubsub
  .schedule("every 15 minutes")
  .timeZone("Asia/Kolkata")
  .onRun(async () => {
    const r = await syncDelivery().catch((e) => { console.error("[delivery sync]", e); return null; });
    if (r?.updated) console.log("[delivery sync]", r);
  });

/** Admin › WhatsApp › Messages: "Refresh delivery status". */
export const syncWhatsAppDelivery = onCall(async (_data: any, context: any) => {
  await requireAdmin(context);
  return syncDelivery();
});
