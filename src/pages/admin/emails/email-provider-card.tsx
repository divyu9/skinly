import { useEffect, useState } from "react";
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { toast } from "sonner";
import { SendIcon } from "lucide-react";
import { db } from "@/lib/firebase-db";
import { Switch } from "@/components/ui/switch.tsx";

type Via = "msg91" | "backendwala";

/**
 * Admin › Emails › Email service: which service sends the transactional mails.
 * Saves settings/emailProvider.via, which functions/src/emailVia.ts reads (it
 * may keep the old answer for a minute). Missing = MSG91. Abandoned cart is
 * marketing and always goes from MSG91.
 */
export function EmailProviderCard() {
  const [via, setVia] = useState<Via | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => onSnapshot(doc(db, "settings", "emailProvider"), (s) => {
    setVia(s.data()?.via === "backendwala" ? "backendwala" : "msg91");
    setFailed(false);
  }, () => setFailed(true)), []);

  const change = async (next: Via) => {
    setBusy(true);
    try {
      await setDoc(doc(db, "settings", "emailProvider"), { via: next, updatedAt: Date.now() }, { merge: true });
      toast.success(next === "backendwala" ? "Order emails now go from Backendwala" : "Order emails now go from MSG91");
    } catch (e: any) { toast.error(e?.message || "Could not save"); }
    finally { setBusy(false); }
  };

  const on = via === "backendwala";
  return (
    <div className="rounded-2xl border-2 border-ink bg-card p-5 shadow-[3px_3px_0_0_var(--ink)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold"><SendIcon className="size-5" /> Email service</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {failed ? "Could not load this setting. Reload the page to try again."
              : via === null ? "Loading…"
              : on ? <>Order, wallet, model and restock emails go from <b>Backendwala</b>.</>
              : <>All emails go from <b>MSG91</b>.</>}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <Switch aria-label="Send through Backendwala" checked={on} disabled={busy || failed || via === null}
            onCheckedChange={(v) => void change(v ? "backendwala" : "msg91")} /> Backendwala
        </label>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Turn off to go back to MSG91. A change takes up to a minute. Abandoned cart emails always go from MSG91, and each email's own on/off switch below still applies.</p>
    </div>
  );
}
