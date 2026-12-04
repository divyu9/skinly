import { getFunctions, httpsCallable } from "firebase/functions";
import { MessageSquareIcon } from "lucide-react";
import { openWhatsAppAfter } from "@/lib/wa-link.ts";

/*
 * One click to ask a customer who left at the payment step what went wrong.
 * The message names what they ordered and carries their own pay link
 * (/pay/<id>?t=…), so they can finish from WhatsApp without rebuilding the cart.
 * If the link can't be fetched the message goes without it.
 */
export function followUpText(order: any, payLink: string): string {
  const first = String(order.shippingAddress?.fullName || order.customerName || "").trim().split(/\s+/)[0] || "";
  const items = (order.items || []).slice(0, 3).map((i: any) => {
    const model = [i.phoneBrand, i.phoneModel].filter(Boolean).join(" ");
    return `• ${i.productTitle || "Skin"}${model ? ` (${model})` : ""}${i.quantity > 1 ? ` × ${i.quantity}` : ""}`;
  });
  if ((order.items || []).length > 3) items.push(`• + ${(order.items || []).length - 3} more`);
  return [
    `Hi ${first || "there"}, Skinly se baat kar rahe hain 👋`,
    ``,
    `Aapka order ₹${Math.round(order.total || 0)} ka payment poora nahi ho paaya:`,
    ...items,
    ``,
    `Kya payment mein koi error aaya, ya model ko lekar koi confusion hai? Batayiye, hum turant solve kar denge 🙏`,
    ...(payLink ? [``, `Yahan se seedha payment poora kar sakte hain:`, payLink] : []),
    ``,
    `Koi aur sawaal ho to isi chat pe reply kar dijiye.`,
  ].join("\n");
}

export function PaymentFollowUpButton({ order }: { order: any }) {
  const phone = order.shippingAddress?.phone || order.phone;
  if (!phone) return null;
  return (
    <button
      type="button"
      title="WhatsApp follow-up: payment kyun reh gaya"
      className="mt-1 inline-flex items-center gap-1 rounded-full border border-green-600/40 bg-green-50 px-2 py-0.5 text-[11px] font-semibold text-green-800 hover:bg-green-100 dark:bg-green-950 dark:text-green-200"
      onClick={(e) => {
        e.stopPropagation();
        const link = httpsCallable(getFunctions(), "adminPayLink")({ orderId: order._id })
          .then((r: any) => String(r?.data?.payLink || ""))
          .catch(() => "");
        openWhatsAppAfter(phone, link.then((l) => followUpText(order, l)));
      }}
    >
      <MessageSquareIcon className="size-3" /> Follow up
    </button>
  );
}
