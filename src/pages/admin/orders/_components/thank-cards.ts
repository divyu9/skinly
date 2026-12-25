import { doc, getDoc } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase-db";
import { normaliseRules } from "@/lib/review-rewards";

/** One card, as public/thank-you-cards.html reads it. */
export type ThankCard = { name: string; photo: string; productId: string; device: string; skin: boolean };

const isSkin = (it: any) => !!it?.coverage || /\b(skin|wrap)s?\b/i.test(String(it?.productTitle || ""));

/** What the skin went on, for "Your laptop is now officially overdressed". */
function deviceOf(it: any): string {
  const t = String(it?.productTitle || "").toLowerCase();
  const found = ([["laptop", /laptop|macbook/], ["tablet", /tablet|ipad|galaxy tab/], ["charger", /charger/], ["lens", /\blens\b/], ["camera", /camera/], ["drone", /drone/], ["gimbal", /gimbal/],
    ["controller", /controller/], ["console", /console|xbox|playstation|series [sx]\b/]] as const).find(([, re]) => re.test(t));
  return found ? found[0] : it?.coverage || /phone/.test(t) ? "phone" : "gadget";
}

/** "RAHUL KUMAR" and "rahul kumar" → "Rahul Kumar"; a name typed with care stays as it is. */
function neatName(raw: unknown): string {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  return s === s.toUpperCase() || s === s.toLowerCase() ? s.toLowerCase().replace(/(^|[\s.'-])\p{L}/gu, (c) => c.toUpperCase()) : s;
}

/** Not a name to call someone by on its own: "Md", "Mohd.", "Dr", an initial. */
const SHORT = /^(m(o|u)?h?a?m*(e|a)?d|md|mohd|mohmd|mhd|sk|shaikh|sheikh|syed|sayyed|dr|mr|mrs|ms|miss|shri|sri|smt|km|er|adv|ca|prof|capt|\p{L}{1,2})\.?$/iu;
/**
 * The name on the card (owner, 25 Dec 2026): a long one is only its first name,
 * "Ananya Krishnamurthy" → "Ananya"; but "MD Shahzad Alam Khan" → "MD Shahzad",
 * because "MD" alone reads odd.
 */
function cardName(raw: unknown): string {
  const full = neatName(raw);
  if (full.length <= 14) return full;
  const words = full.split(" ");
  let n = 1;
  while (n < words.length && SHORT.test(words[n - 1])) n++;
  return words.slice(0, n).join(" ");
}

/** The order's first skin is the one in the photo; with no skin in it, its first item. */
export function thankCard(order: any): ThankCard {
  const items: any[] = Array.isArray(order?.items) ? order.items : [];
  const it = items.find((i) => isSkin(i) && i.productImage) || items.find((i) => i?.productImage) || items[0] || {};
  return { name: cardName(order?.shippingAddress?.fullName), photo: String(it.productImage || ""), productId: String(it.productId || ""), device: deviceOf(it), skin: isSkin(it) };
}

const productPhoto = async (id: string): Promise<string> => {
  const p: any = (await getDoc(doc(db, "products", id))).data();
  return (p?.images || []).map((i: any) => (typeof i === "string" ? i : i?.url)).find(Boolean) || "";
};
/** The most a photo review pays back, as Admin › Reviews has it; 0 leaves it off the cards. */
const cashback = async (): Promise<number> => {
  const r = normaliseRules((await getDoc(doc(db, "settings", "reviewRewards"))).data());
  return r.enabled && r.photoPct > 0 ? r.maxAmount : 0;
};

/**
 * Opens the cards in a window of their own: the design, 6 or 4 a page and the
 * language are chosen there. Call it straight from the click, or the browser
 * blocks the window. The names go to it in memory only (window.__orderCards).
 */
export function openThankCards(cards: ThankCard[]): Window | null {
  if (!cards.length) return null;
  (window as any).__orderCards = { cards, productPhoto, cashback: cashback() };
  const w = window.open("/thank-you-cards.html", "skinly-thank-you-cards", "popup,width=1300,height=900");
  if (!w) toast.error("The browser blocked the thank-you cards window. Allow pop-ups for this site, then press again.", { duration: 10000 });
  else w.focus();
  return w;
}

/** Whether the cards open along with the labels: on until it is unticked. */
export const cardsWithLabels = (): boolean => { try { return localStorage.getItem("cardsWithLabels") !== "no"; } catch { return true; } };
export const saveCardsWithLabels = (on: boolean) => { try { localStorage.setItem("cardsWithLabels", on ? "yes" : "no"); } catch { /* fine */ } };
