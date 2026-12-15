import * as admin from "firebase-admin";
import { HttpsError } from "firebase-functions/v1/https";

/*
 * Backendwala WhatsApp (whatsapp.backendwala.com): our own Meta Tech Provider and, since 13 Dec 2026, the
 * only WhatsApp sender. The number +91 93549 11121 sits in workspace "SKINLY", account "Skinly - Mad House
 * Media". A message names an approved Meta template; the portal fills header / body / button and charges its
 * wallet. The API key (bw_live_…) lives in functions/.env as BACKENDWALA_API_KEY, never in Firestore.
 *
 *   POST /v1/messages  { to, template, language, params[], header?: { link }, buttons?: [suffix], clientRef }
 *     202 { id, status: "accepted" } · error { error: { code, message } } — 402 wallet low, 429/5xx retry.
 *   GET  /v1/messages/{id}  { status, deliveredAt, readAt, error }
 */
const BASE = (process.env.BACKENDWALA_API_URL || "https://whatsapp.backendwala.com/v1/messages").replace(/\/+$/, "");

export type BwSend = {
  to: string; // 10 digits or with 91
  template: string;
  language?: string;
  params?: string[];
  headerImage?: string;
  buttons?: string[];
  clientRef?: string;
  /** The portal answers a repeat of this key (24h) with the first result instead of sending; default clientRef. */
  idempotencyKey?: string;
};
export type BwResult = { ok: boolean; status: number; id: string; text: string; reason: string; retry: boolean };

/** Meta's own passing faults (the portal relays them as 422): something went wrong, service down, too fast. */
const META_TEMPORARY = /\b(131000|131016|131056|130429)\b/;

const key = () => process.env.BACKENDWALA_API_KEY || "";
export const backendwalaReady = () => !!key();

export async function sendBackendwala(m: BwSend): Promise<BwResult> {
  if (!key()) return { ok: false, status: 0, id: "", text: "", reason: "BACKENDWALA_API_KEY is not in functions/.env", retry: false };
  const fetch = require("node-fetch");
  const to = String(m.to).replace(/\D/g, "").slice(-10);
  const body: any = {
    to: `91${to}`, template: m.template, language: m.language || "en",
    // Meta refuses a newline inside a value.
    params: (m.params || []).map((p) => String(p ?? "").replace(/\s*\n\s*/g, " ")),
  };
  if (m.headerImage) body.header = { link: m.headerImage };
  if (m.buttons?.length) body.buttons = m.buttons;
  if (m.clientRef) body.clientRef = m.clientRef;
  let res: any;
  try {
    res = await fetch(BASE, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key()}`, "Content-Type": "application/json",
        ...(m.idempotencyKey || m.clientRef ? { "Idempotency-Key": String(m.idempotencyKey || m.clientRef).slice(0, 100) } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch (e: any) {
    return { ok: false, status: 0, id: "", text: "", reason: `Backendwala unreachable: ${e?.message || e}`, retry: true };
  }
  const text = await res.text();
  let j: any = {};
  try { j = JSON.parse(text); } catch { /* below */ }
  if (res.ok && j?.id) return { ok: true, status: res.status, id: String(j.id), text, reason: "", retry: false };
  const msg = j?.error?.message || text.slice(0, 200);
  const reason = res.status === 402 ? `Backendwala wallet is low — recharge the portal (${msg})` : `Backendwala ${res.status}: ${msg}`;
  return { ok: false, status: res.status, id: "", text, reason, retry: res.status === 402 || res.status === 429 || res.status >= 500 || META_TEMPORARY.test(msg) };
}

/** One message's status from the portal, or null when it can't be read. */
export async function backendwalaStatus(id: string): Promise<{ status: string; deliveredAt?: number; readAt?: number; error?: string } | null> {
  if (!key() || !id) return null;
  const fetch = require("node-fetch");
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key()}` } });
    if (!res.ok) return null;
    const j: any = await res.json();
    const at = (v: any) => (v == null || v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : Date.parse(String(v)) || undefined);
    const e = j?.error;
    return {
      status: String(j?.status || "").toLowerCase(),
      deliveredAt: at(j?.deliveredAt),
      readAt: at(j?.readAt),
      error: e ? String(typeof e === "object" ? e.message || e.code || JSON.stringify(e) : e).slice(0, 300) : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * A one-time code as the approved authentication template (settings/cartSaveOtp.templateName, default
 * skinly_otp). The portal fills body {{1}} and the copy-code button from the one value. Used by checkout,
 * save-cart, login and COD verification alike.
 */
export async function sendOtpWhatsApp(phone: string, otp: string, tag: string): Promise<void> {
  if (!key()) throw new HttpsError("failed-precondition", "WhatsApp is not set up");
  const s = ((await admin.firestore().doc("settings/cartSaveOtp").get()).data() || {}) as any;
  const r = await sendBackendwala({ to: phone, template: String(s.templateName || "skinly_otp"), language: String(s.language || "en"), params: [otp] });
  if (!r.ok) {
    console.error(`[${tag}] OTP send failed`, { status: r.status, reason: r.reason });
    throw new HttpsError("unavailable", "Could not send the code on WhatsApp. Check the number and try again.");
  }
}
