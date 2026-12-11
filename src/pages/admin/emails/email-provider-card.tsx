import { useEffect, useState } from "react";
import { doc, onSnapshot, setDoc } from "firebase/firestore";
import { toast } from "sonner";
import { SendIcon } from "lucide-react";
import { db } from "@/lib/firebase-db";
import { Switch } from "@/components/ui/switch.tsx";

type Via = "msg91" | "backendwala";

/** Mails only Backendwala has (EXTRA_TEMPLATES in functions/src/emailVia.ts). */
const EXTRAS: [string, string, string][] = [
  ["restock_requested", "Restock request noted", "Right after a customer taps Notify me and leaves an email"],
  ["out_for_delivery", "Out for delivery", "The day the parcel arrives, with tracking and the cash to keep ready"],
  ["install_guide", "Installation guide", "A day after delivery, with the steps and the video link"],
  ["review_request", "Review request", "Three days after delivery, if there is no review yet"],
  ["referral_friend_ordered", "Referral: friend ordered", "To the referrer, when their friend's order is confirmed"],
  ["referral_reward_paid", "Referral: reward paid", "To the referrer, in place of the wallet credit email"],
];

/**
 * Admin › Emails › Email service: which service sends the transactional mails,
 * and the extra mails only Backendwala has. Saves settings/emailProvider,
 * which functions/src/emailVia.ts reads (it may keep the old answer for a
 * minute). Missing = MSG91, extras off. Abandoned cart always goes from MSG91.
 */
export function EmailProviderCard() {
  const [via, setVia] = useState<Via | null>(null);
  const [extra, setExtra] = useState<Record<string, unknown>>({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => onSnapshot(doc(db, "settings", "emailProvider"), (s) => {
    setVia(s.data()?.via === "backendwala" ? "backendwala" : "msg91");
    setExtra(s.data()?.extra || {});
    setFailed(false);
  }, () => setFailed(true)), []);

  const save = async (change: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await setDoc(doc(db, "settings", "emailProvider"), { ...change, updatedAt: Date.now() }, { merge: true });
      toast.success(done);
    } catch (e: any) { toast.error(e?.message || "Could not save"); }
    finally { setBusy(false); }
  };

  const on = via === "backendwala";
  const locked = busy || failed || via === null;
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
          <Switch aria-label="Send through Backendwala" checked={on} disabled={locked}
            onCheckedChange={(v) => void save({ via: v ? "backendwala" : "msg91" }, v ? "Emails now go from Backendwala" : "Emails now go from MSG91")} /> Backendwala
        </label>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Turn off to go back to MSG91. A change takes up to a minute. Abandoned cart emails always go from MSG91, and each email's own on/off switch below still applies.</p>

      <div className="mt-4 border-t pt-4">
        <h3 className="text-sm font-bold">Extra emails</h3>
        <p className="text-xs text-muted-foreground">{on ? "These go from Backendwala only." : "Turn on Backendwala above to use these."}</p>
        <ul className="mt-2 divide-y">
          {EXTRAS.map(([key, label, when]) => (
            <li key={key}>
              <label className="flex items-center justify-between gap-3 py-2">
                <span><span className="block text-sm font-semibold">{label}</span><span className="block text-xs text-muted-foreground">{when}</span></span>
                <Switch aria-label={label} checked={extra[key] === true} disabled={locked || !on}
                  onCheckedChange={(v) => void save({ extra: { [key]: v } }, `${label}: ${v ? "on" : "off"}`)} />
              </label>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
