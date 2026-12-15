import { useEffect, useRef, useState } from "react";
import { CheckCircle2Icon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Scanner } from "./Scanner.tsx";
import { useRemotePhone, type Answer } from "./remote.ts";
import { arm, signal } from "./beep.ts";

/**
 * /backend-skinly/scanner#<session>: the phone paired as the computer's
 * scanner (remote.ts). The parcel shows on the computer; here are only the
 * camera, the colour of the result, and Sellable / Damaged.
 */
export default function ScannerPhone() {
  const [id] = useState(() => location.hash.slice(1));
  const [started, setStarted] = useState(false);
  const [code, setCode] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [waiting, setWaiting] = useState<"" | "find" | "save">("");
  const [slow, setSlow] = useState(false);
  const [count, setCount] = useState(0);
  const current = useRef("");

  const next = () => { current.current = ""; setCode(""); setAnswer(null); setWaiting(""); setSlow(false); };
  const { state, send } = useRemotePhone(id, (a) => {
    if (a.code !== current.current) {
      // A parcel saved earlier was refused by the server after all.
      if (a.state !== "error" || !a.late) return;
      current.current = a.code; setCode(a.code);
    }
    setWaiting(""); setSlow(false); setAnswer(a);
    signal(a.state === "saved" ? "saved" : a.state === "found" ? "read" : "bad");
    if (a.state === "saved") { setCount((n) => n + 1); setTimeout(() => { if (current.current === a.code) next(); }, 700); }
  });
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, [waiting]);
  useEffect(() => {
    const m = document.createElement("meta"); m.name = "robots"; m.content = "noindex"; document.head.append(m);
    document.title = "Scanner | Skinly";
    return () => m.remove();
  }, []);
  // The screen stays on between parcels.
  useEffect(() => {
    if (!started) return;
    let lock: any;
    const keep = () => { if (document.visibilityState === "visible") void (navigator as any).wakeLock?.request("screen").then((l: any) => { lock = l; }).catch(() => {}); };
    keep();
    document.addEventListener("visibilitychange", keep);
    return () => { document.removeEventListener("visibilitychange", keep); void lock?.release?.(); };
  }, [started]);

  const go = (act: "find" | "good" | "damaged", c: string) => {
    setWaiting(act === "find" ? "find" : "save"); setSlow(false);
    send(act, c).catch(() => { setWaiting(""); signal("bad"); setAnswer({ code: c, state: "error", skus: [], name: "", text: "Not sent. Check the phone's internet.", at: 0 }); });
  };
  const read = (c: string) => {
    signal("tick"); current.current = c; setCode(c); setAnswer(null); go("find", c); };

  const bad = answer && ["missing", "returned", "error"].includes(answer.state);
  return (
    <main className="fixed inset-0 flex flex-col gap-3 overflow-y-auto bg-neutral-950 p-3 text-white" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
      <header className="flex items-center justify-between text-sm font-semibold">
        <span className="flex items-center gap-2"><span className={`size-2.5 rounded-full ${state === "on" ? "bg-green-500" : "bg-red-500"}`} /> {state === "on" ? "Connected to the computer" : state === "connecting" ? "Connecting…" : "Not connected"}</span>
        <span className="tabular-nums">{count} saved</span>
      </header>

      {state === "gone" ? (
        <div className="m-auto max-w-sm text-center"><TriangleAlertIcon className="mx-auto mb-3 size-12 text-red-500" /><p className="text-xl font-bold">This link has ended</p><p className="mt-2 text-neutral-300">On the computer, open Meesho, press "Use a phone as scanner", and scan the new QR code.</p></div>
      ) : !started ? (
        // A tap is needed once: phones allow the beep only after one.
        <button type="button" onClick={() => { arm(); setStarted(true); }} className="m-auto flex flex-col items-center gap-4 rounded-3xl bg-green-600 px-10 py-8 text-2xl font-bold"><SmartphoneIcon className="size-14" /> Start scanning</button>
      ) : (
        <>
          <Scanner active={!code} onCode={read} className={code ? "h-[28dvh] shrink-0 opacity-50" : "min-h-0 flex-1"} />
          {code && (
            <section aria-live="assertive" className={`flex flex-1 flex-col rounded-2xl p-4 ${bad ? "bg-red-600" : answer ? "bg-green-700" : "bg-neutral-800"}`}>
              {!answer ? <p className="text-xl font-bold">{slow ? "The computer isn't answering" : "Checking…"}</p>
                : <p className="flex items-center gap-2 text-2xl font-bold">{bad ? <TriangleAlertIcon className="size-7 shrink-0" /> : <CheckCircle2Icon className="size-7 shrink-0" />}
                  {{ found: "Scanned", saved: "Added to returns", missing: "Not in the labels", returned: "Already scanned", error: "Not saved" }[answer.state]}</p>}
              {answer?.skus.map((s, i) => <p key={i} className="mt-2 break-all font-mono text-2xl font-bold leading-tight">{s}</p>)}
              {answer?.name && <p className="mt-1 text-lg">{answer.name}</p>}
              <p className="mt-2 text-white/85">{slow ? "Keep the Meesho page open on the computer, with Scan return on screen." : answer?.text || code}</p>
              <div className="mt-auto space-y-3 pt-4">
                {answer?.state === "found" && (
                  <div className="grid grid-cols-2 gap-3">
                    <Button disabled={!!waiting} className="h-20 bg-white text-xl font-bold text-green-800 hover:bg-white/90" onClick={() => go("good", code)}>Sellable</Button>
                    <Button disabled={!!waiting} className="h-20 bg-neutral-900 text-xl font-bold text-white hover:bg-neutral-800" onClick={() => go("damaged", code)}>Damaged</Button>
                  </div>
                )}
                {answer?.state !== "saved" && <Button variant="outline" className="h-14 w-full border-white/60 bg-transparent text-lg font-semibold text-white hover:bg-white/10 hover:text-white" onClick={next}>{bad ? "Scan again" : "Cancel, scan again"}</Button>}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
