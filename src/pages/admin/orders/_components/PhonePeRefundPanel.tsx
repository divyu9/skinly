import { useState } from "react";
import { toast } from "sonner";
import { RotateCcwIcon, RefreshCwIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";

/**
 * Refund a PhonePe payment back to the customer's UPI / card / bank
 * (functions: phonepeRefund.ts). Shows every refund asked for on this order
 * and where it stands; PhonePe's callback updates it, and "Check status"
 * asks PhonePe directly.
 */

const STATE: Record<string, { label: string; cls: string }> = {
  COMPLETED: { label: "✅ Refunded", cls: "bg-green-50 border-green-200 text-green-900" },
  FAILED: { label: "❌ Failed", cls: "bg-red-50 border-red-200 text-red-900" },
  PENDING: { label: "⏳ Processing", cls: "bg-amber-50 border-amber-200 text-amber-900" },
  CREATED: { label: "⏳ Sending", cls: "bg-amber-50 border-amber-200 text-amber-900" },
};

const rs = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

async function call(name: string, payload: unknown): Promise<any> {
  const [{ functions }, { httpsCallable }] = await Promise.all([import("@/lib/firebase"), import("firebase/functions")]);
  return (await httpsCallable(functions, name)(payload)).data;
}

export function PhonePeRefundPanel({ order }: { order: any }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState("");
  // The answer just received, shown until the order itself catches up.
  const [latest, setLatest] = useState<Record<string, string>>({});

  const isRefunded = order?.paymentStatus === "refunded";
  const paidOnline = (order?.paymentStatus === "success" || isRefunded) && order?.paymentTransactionId
    && String(order?.paymentMethod || "").toLowerCase() !== "cod";
  if (!paidOnline) return null;

  const paid = Number(order.paymentAmountPaise) || Math.round(Number(order.amountPayable ?? order.total) * 100);
  const reserved = Number(order.phonepeRefundReservedPaise) || 0;
  const refunded = Number(order.phonepeRefundedPaise) || 0;
  const left = isRefunded ? 0 : Math.max(0, paid - reserved);
  const notSent = ["pending_payment", "payment_verification", "processing", "ready_to_ship"].includes(String(order.status));
  const refunds: any[] = Array.isArray(order.phonepeRefunds) ? [...order.phonepeRefunds].reverse() : [];

  const refund = async () => {
    const n = Number(amount || left / 100);
    if (!(n >= 1)) { toast.error("Amount daalo (kam se kam ₹1)"); return; }
    if (n * 100 > left) { toast.error(`Sirf ${rs(left)} refund ho sakta hai`); return; }
    if (!window.confirm(`₹${n} PhonePe se customer ke original payment method pe refund karna hai?\n\n${Math.round(n * 100) >= left && notSent ? "Poora refund hai, isliye order cancel ho jayega, stock wapas aayega, aur customer ko email/WhatsApp jayega." : "Order ka status nahi badlega, aur customer ko message nahi jayega."}\n\nYe wapas nahi hoga.`)) return;
    setBusy(true);
    try {
      const r = await call("adminPhonePeRefund", { orderId: String(order._id), amount: n, reason });
      setLatest((m) => ({ ...m, [r.refundId]: r.state }));
      if (r.state === "COMPLETED") toast.success(r.message || "Refund ho gaya");
      else if (r.state === "FAILED") toast.error(`Refund nahi hua — ${r.message}`, { duration: 15000 });
      else toast.info(r.message || "PhonePe ne refund le liya, bank confirm kar raha hai", { duration: 10000 });
      if (r.cancelled) toast.success(`Order cancel ho gaya, stock wapas aa gaya${r.told ? ", customer ko bata diya" : ". Customer ko message nahi gaya"}`, { duration: 10000 });
      if (r.courierBooked) toast.warning("Is order ka courier book hai. Use courier ke panel se bhi cancel karo.", { duration: 20000 });
      setAmount(""); setReason("");
    } catch (e: any) {
      toast.error(e?.message || "Refund nahi ho paaya", { duration: 15000 });
    } finally {
      setBusy(false);
    }
  };

  const check = async (refundId: string) => {
    setChecking(refundId);
    try {
      const r = await call("adminPhonePeRefundStatus", { refundId });
      setLatest((m) => ({ ...m, [refundId]: r.state }));
      if (r.state === "COMPLETED") toast.success("PhonePe: refund ho gaya ✅");
      else if (r.state === "FAILED") toast.error(`PhonePe: refund fail hua${r.message ? ` — ${r.message}` : ""}`);
      else toast.info("Abhi processing mein hai. Thodi der baad dobara check karo.");
    } catch (e: any) {
      toast.error(e?.message || "Status nahi mila");
    } finally {
      setChecking("");
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <RotateCcwIcon className="size-4" /> Refund via PhonePe
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-md bg-muted/50 p-2"><div className="text-xs text-muted-foreground">Paid</div><div className="font-semibold">{rs(paid)}</div></div>
          <div className="rounded-md bg-muted/50 p-2"><div className="text-xs text-muted-foreground">Refunded</div><div className="font-semibold">{rs(refunded)}</div></div>
          <div className="rounded-md bg-muted/50 p-2"><div className="text-xs text-muted-foreground">Left</div><div className="font-semibold">{rs(left)}</div></div>
        </div>

        {refunds.map((r) => {
          const state = (TERMINAL(latest[r.id]) ? latest[r.id] : r.state) || "PENDING";
          const s = STATE[state] || STATE.PENDING;
          return (
            <div key={r.id} className={`rounded-md border p-2 ${s.cls}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{s.label} · {rs(Number(r.amountPaise) || 0)}</span>
                {!TERMINAL(state) && (
                  <Button size="sm" variant="outline" className="h-7" disabled={checking === r.id} onClick={() => check(r.id)}>
                    <RefreshCwIcon className={`size-3 mr-1 ${checking === r.id ? "animate-spin" : ""}`} /> Check status
                  </Button>
                )}
              </div>
              <div className="text-xs opacity-80 mt-1">
                {r.at ? new Date(r.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}
                {r.reason ? ` · ${r.reason}` : ""}
                {state === "FAILED" && (r.message || r.code) ? ` · ${r.message || r.code}` : ""}
              </div>
              <div className="text-[10px] font-mono opacity-60 mt-0.5">{r.id}</div>
            </div>
          );
        })}

        {left >= 100 ? (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input type="number" min="1" step="1" placeholder={`Amount (max ₹${left / 100})`} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <Input placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button className="w-full" disabled={busy} onClick={refund}>
              <RotateCcwIcon className="size-4 mr-2" />
              {busy ? "Refunding…" : `Refund ${amount ? `₹${amount}` : rs(left)} via PhonePe`}
            </Button>
            <p className="text-xs text-muted-foreground">{notSent ? "Poora refund karne par order apne aap cancel ho jata hai. " : ""}Paisa customer ke UPI / card / bank mein wapas jaata hai (wallet mein nahi). Bank mein aane mein 3–7 din lag sakte hain.</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Poora payment refund ho chuka hai (ya processing mein hai).</p>
        )}
      </CardContent>
    </Card>
  );
}

function TERMINAL(s: string | undefined) {
  return s === "COMPLETED" || s === "FAILED";
}
