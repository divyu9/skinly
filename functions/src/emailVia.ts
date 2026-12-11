import * as crypto from "crypto";
import * as admin from "firebase-admin";

/**
 * Where a transactional email goes: MSG91 (as before) or Backendwala's notify service (ZeptoMail).
 *
 * Every place that used to POST to MSG91 now hands the very same MSG91 body to sendEmailVia(). When the switch
 * says "backendwala" and the usecase has a copy there, the same variables go to Backendwala, which renders the
 * same HTML MSG91 had (English only) and sends it from orders@goskinly.com / hello@goskinly.com. Otherwise the
 * body goes to MSG91 exactly as it did.
 *
 * The switch (Firestore, no deploy needed):
 *   settings/emailProvider.via = "backendwala" | "msg91"            for every transactional usecase
 *   emailUsecaseTemplates/<row>.sendVia = "backendwala" | "msg91"   for one usecase (wins over the above)
 * Missing = "msg91". abandoned_cart (marketing) has no Backendwala copy, so it always stays on MSG91.
 *
 * The request is signed with NOTIFY_SECRET_GOSKINLY (functions/.env, same value as mhm-control's secret of that
 * name): x-mhm-ts + x-mhm-signature = hex HMAC-SHA256 of `${ts}.${body}`.
 */

const MSG91_EMAIL_ENDPOINT = "https://control.msg91.com/api/v5/email/send";
const NOTIFY_URL = process.env.NOTIFY_URL || "https://asia-south1-mhm-control.cloudfunctions.net/notifySend";

/** Our usecase → its template at Backendwala. Not listed = MSG91 only. */
export const BACKENDWALA_TEMPLATES: Record<string, string> = {
  order_confirmed: "gs_order_confirmed",
  payment_failed: "gs_payment_failed",
  order_dispatched: "gs_order_dispatched",
  order_delivered: "gs_order_delivered",
  order_cancelled: "gs_order_cancelled",
  packing_video: "gs_packing_video",
  admin_new_order: "gs_admin_new_order",
  wallet_credited: "gs_wallet_credited",
  wallet_refund: "gs_wallet_refund",
  model_requested: "gs_model_requested",
  model_added: "gs_model_added",
  back_in_stock: "gs_back_in_stock",
};

/**
 * Mails MSG91 has no template for. Each is off until switched on in Admin › Emails
 * (settings/emailProvider.extra.<usecase> = true), and goes only while `via` is "backendwala".
 */
export const EXTRA_TEMPLATES: Record<string, string> = {
  restock_requested: "gs_restock_requested",
  install_guide: "gs_install_guide",
  out_for_delivery: "gs_out_for_delivery",
  review_request: "gs_review_request",
  referral_friend_ordered: "gs_referral_friend_ordered",
  referral_reward_paid: "gs_referral_reward_paid",
};

let cache: { at: number; via: string; extra: Record<string, unknown> } | null = null;

async function provider(db: admin.firestore.Firestore) {
  if (!cache || Date.now() - cache.at > 60_000) {
    const d = (await db.collection("settings").doc("emailProvider").get()).data() as any;
    cache = { at: Date.now(), via: String(d?.via || "msg91"), extra: d?.extra || {} };
  }
  return cache;
}

/** Is this extra mail switched on (and Backendwala the service)? */
export async function extraOn(db: admin.firestore.Firestore, usecaseKey: string): Promise<boolean> {
  if (!EXTRA_TEMPLATES[usecaseKey] || !process.env.NOTIFY_SECRET_GOSKINLY) return false;
  try {
    const p = await provider(db);
    return p.via === "backendwala" && p.extra[usecaseKey] === true;
  } catch { return false; }
}

/** One extra mail, logged in emailMessages like the rest. The caller has checked extraOn(). */
export async function sendExtraEmail(
  db: admin.firestore.Firestore, usecaseKey: string, to: string, name: string,
  variables: Record<string, string>, meta: Record<string, unknown> = {},
): Promise<boolean> {
  const res = await sendBackendwala(usecaseKey, { recipients: [{ to: [{ email: to, name }], variables }] });
  await db.collection("emailMessages").add({
    createdAt: Date.now(), recipientEmail: to, usecaseKey, templateName: usecaseKey, sentVia: "backendwala", ...meta,
    status: res.ok ? "sent" : "failed", ...(res.ok ? {} : { errorMessage: res.text.slice(0, 500) }),
  });
  return res.ok;
}

/** "backendwala" or "msg91" for this usecase. */
export async function emailRoute(db: admin.firestore.Firestore, usecaseKey: string): Promise<"backendwala" | "msg91"> {
  if (!BACKENDWALA_TEMPLATES[usecaseKey] || !process.env.NOTIFY_SECRET_GOSKINLY) return "msg91";
  try {
    const row = await db.collection("emailUsecaseTemplates").where("usecaseKey", "==", usecaseKey).limit(1).get();
    const own = row.empty ? "" : String(row.docs[0].data().sendVia || "");
    if (own === "backendwala" || own === "msg91") return own;
    return (await provider(db)).via === "backendwala" ? "backendwala" : "msg91";
  } catch (e: any) {
    console.error("emailRoute: falling back to MSG91", usecaseKey, e?.message || e);
    return "msg91";
  }
}

export interface SendResult { ok: boolean; status: number; text: string; via: "backendwala" | "msg91" }

/** One MSG91-shaped send ({ template_id, recipients: [{ to: [{email, name}], variables }], from, domain }). */
export async function sendEmailVia(
  db: admin.firestore.Firestore,
  usecaseKey: string,
  authkey: string,
  msg91Body: any,
): Promise<SendResult> {
  if ((await emailRoute(db, usecaseKey)) === "backendwala") return sendBackendwala(usecaseKey, msg91Body);
  const res = await fetch(MSG91_EMAIL_ENDPOINT, {
    method: "POST",
    headers: { authkey, "Content-Type": "application/json" },
    body: JSON.stringify(msg91Body),
  });
  return { ok: res.ok, status: res.status, text: await res.text(), via: "msg91" };
}

async function sendBackendwala(usecaseKey: string, msg91Body: any): Promise<SendResult> {
  const secret = process.env.NOTIFY_SECRET_GOSKINLY || "";
  const template = BACKENDWALA_TEMPLATES[usecaseKey] || EXTRA_TEMPLATES[usecaseKey];
  const out: { email: string; ok: boolean; id?: string; error?: string }[] = [];
  let status = 200;
  for (const r of Array.isArray(msg91Body?.recipients) ? msg91Body.recipients : []) {
    const variables = Object.fromEntries(Object.entries(r?.variables || {}).map(([k, v]) => [k, v === undefined || v === null ? "" : String(v)]));
    for (const to of Array.isArray(r?.to) ? r.to : []) {
      const requestId = `${usecaseKey}.${Date.now()}.${crypto.randomBytes(5).toString("hex")}`;
      const body = JSON.stringify({
        kind: "notify", caller: "goskinly", brand: "goskinly", lang: "en", requestId, template,
        to: { email: String(to?.email || ""), name: String(to?.name || "") }, data: variables,
      });
      const ts = String(Date.now());
      const sig = crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
      try {
        const res = await fetch(NOTIFY_URL, { method: "POST", headers: { "content-type": "application/json", "x-mhm-ts": ts, "x-mhm-signature": sig }, body });
        const j: any = await res.json().catch(() => ({}));
        if (!res.ok || !j?.ok) status = res.ok ? 502 : res.status;
        out.push({ email: String(to?.email || ""), ok: res.ok && !!j?.ok, id: j?.id, error: j?.ok ? undefined : String(j?.error || j?.status || `HTTP ${res.status}`) });
      } catch (e: any) {
        status = 503;
        out.push({ email: String(to?.email || ""), ok: false, error: String(e?.message || e).slice(0, 200) });
      }
    }
  }
  const ok = out.length > 0 && out.every((x) => x.ok);
  if (!ok) console.error(`${usecaseKey}: Backendwala email failed`, out);
  // request_id: what emailMessages keeps as providerId (msg91Ref reads it).
  return { ok, status: ok ? 200 : status, text: JSON.stringify({ via: "backendwala", request_id: out.map((x) => x.id).filter(Boolean).join(","), results: out }), via: "backendwala" };
}
