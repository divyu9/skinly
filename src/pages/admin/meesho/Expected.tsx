import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { toast } from "sonner";
import { desk, DropZone, fail, lastSeen, when } from "./common.tsx";
import { readReturnsCsv, type Ret } from "./files.ts";

type Row = Ret & { awb: string; orderNo: string; skus: string[]; scanned: { at: number; good: number; damaged: number; sentAgain?: boolean } | null };
const result = (r: Row) => (!r.scanned ? "" : r.scanned.sentAgain ? "Sent again" : [r.scanned.good ? (r.scanned.good > 1 ? `${r.scanned.good} good` : "Good") : "", r.scanned.damaged ? (r.scanned.damaged > 1 ? `${r.scanned.damaged} damaged` : "Damaged") : ""].filter(Boolean).join(", "));
const typeOf = (r: Row) => (r.type === "customer" ? "Customer return" : r.type === "rto" ? "RTO" : "");
const time = (s: string) => Date.parse(s) || 0;

/**
 * Meesho's own list of returns (a CSV, uploaded here) against what was
 * scanned: a parcel Meesho calls delivered that nobody has scanned is missing.
 */
export function Expected({ version }: { version: unknown }) {
  const [rows, setRows] = useState<Row[]>(() => lastSeen.get("expected") || []);
  const [show, setShow] = useState<"left" | "done" | "coming">("left");
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState(0);
  const upload = async (files: File[]) => {
    setBusy(true);
    try {
      if (files.some((f) => !/\.csv$/i.test(f.name))) throw new Error("Choose the returns list as a .csv file. Label PDFs go in Labels and packing.");
      let added = 0, already = 0;
      for (const f of files) {
        const list = await readReturnsCsv(f);
        if (!list.length) throw new Error(`${f.name}: no returns found in it`);
        for (let i = 0; i < list.length; i += 50) {
          const r = await desk("importLabels", { source: "returns_report", labels: list.slice(i, i + 50).map(({ awb, lines, page, ret }) => ({ awb, lines, page, ret })) });
          added += r.added; already += r.already;
        }
      }
      toast.success(`${added} returns added${already ? `, ${already} updated` : ""}. You can scan them now.`);
    } catch (e) { fail(e); } finally { setBusy(false); setUploads((n) => n + 1); }
  };
  const [marking, setMarking] = useState("");
  const sentAgain = async (r: Row, undo = false) => {
    if (!undo && !window.confirm(`${r.skus.join(", ")}\n\nAlready repacked and sent for another order? It is taken off this list, and no stock is added anywhere.`)) return;
    setMarking(r.awb);
    try {
      await desk("sentAgain", { awb: r.awb, undo });
      toast.success(undo ? "Back on the list" : "Marked as sent again");
      setUploads((n) => n + 1);
    } catch (e) { fail(e); } finally { setMarking(""); }
  };
  const action = (r: Row) => (r.state === "delivered" && !r.scanned ? <Button size="sm" variant="outline" className="h-10 md:h-9" disabled={!!marking} onClick={() => void sentAgain(r)}>Sent again</Button>
    : r.scanned?.sentAgain ? <Button size="sm" variant="ghost" className="h-10 md:h-9" disabled={!!marking} onClick={() => void sentAgain(r, true)}>Undo</Button> : null);
  useEffect(() => {
    let alive = true;
    desk("expected").then((r) => { lastSeen.set("expected", r.list); if (alive) setRows(r.list); }).catch((e) => { if (alive) fail(e); });
    return () => { alive = false; };
  }, [version, uploads]);

  const groups = useMemo(() => {
    const sorted = [...rows].sort((a, b) => time(b.on) - time(a.on) || a.awb.localeCompare(b.awb));
    return {
      left: sorted.filter((r) => r.state === "delivered" && !r.scanned),
      done: sorted.filter((r) => r.scanned).sort((a, b) => b.scanned!.at - a.scanned!.at),
      coming: sorted.filter((r) => r.state === "transit" && !r.scanned).reverse(),
    };
  }, [rows]);
  const box = (
    <DropZone accept=".csv" multiple busy={busy} onFiles={(f) => void upload(f)}>
      <span className="font-semibold">{rows.length ? "Upload a newer returns list (CSV)" : "Upload Meesho's returns list (CSV)"}</span>
      <span className="text-xs text-muted-foreground"><span className="hidden md:inline">Drop the file here, or click to choose it. </span>The same parcel is never added twice.</span>
    </DropZone>
  );
  if (!rows.length) {
    return (
      <Card>
        <CardHeader><CardTitle>Returns Meesho says you should have</CardTitle></CardHeader>
        <CardContent className="space-y-3"><p className="text-sm text-muted-foreground">After this, scanning a parcel's AWB shows its SKU, and any parcel that never reached you is listed here.</p>{box}</CardContent>
      </Card>
    );
  }
  const list = groups[show];
  return (
    <Card>
      <CardHeader><CardTitle>Returns Meesho says you should have</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-2">
          {([["left", "not scanned yet"], ["done", "scanned or sent"], ["coming", "on the way"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}
              className={`rounded-xl border-2 p-3 text-center ${k === "left" && groups.left.length ? "bg-red-50 text-red-800" : k === "done" ? "bg-green-50 text-green-900" : ""} ${show === k ? "border-ink" : "border-border"}`}>
              <span className="block text-3xl font-bold tabular-nums">{groups[k].length}</span><span className="text-xs font-medium sm:text-sm">{label}</span>
            </button>
          ))}
        </div>
        {show === "left" && groups.left.length > 0 && <p className="text-sm text-muted-foreground">Meesho has marked these delivered to you. Press Sent again for one you already repacked for another order. Any still here after you scan everything is missing: raise it on Meesho.</p>}
        {!list.length && <p className="py-4 text-center text-sm text-muted-foreground">{show === "left" ? "Every delivered return has been scanned." : "Nothing here."}</p>}

        <div className="divide-y md:hidden">
          {list.map((r) => (
            <div key={r.awb} className="py-3 text-sm">
              <p className="break-all font-mono font-bold">{r.awb}</p>
              {r.skus.map((x, i) => <p key={i} className="break-all font-mono text-xs">{x}</p>)}
              <p className="text-muted-foreground">{[typeOf(r), r.reason, show === "coming" ? r.on && `due ${r.on}` : r.on && `delivered ${r.on}`].filter(Boolean).join(" · ")}</p>
              {r.scanned && <p className={`font-semibold ${r.scanned.damaged ? "text-red-700" : "text-green-800"}`}>{result(r)}, {when(r.scanned.at)}</p>}
              {action(r) && <div className="mt-2">{action(r)}</div>}
            </div>
          ))}
        </div>
        {list.length > 0 && (
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead><tr className="border-b-2 text-left text-xs text-muted-foreground [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:py-2 [&>th]:font-semibold"><th>AWB</th><th>SKU</th><th>Type</th><th>{show === "coming" ? "Due" : "Delivered"}</th><th>Scanned</th><th /></tr></thead>
              <tbody className="divide-y">
                {list.map((r) => (
                  <tr key={r.awb} className="align-top [&>td]:px-2 [&>td]:py-2.5">
                    <td className="font-mono text-xs font-bold">{r.awb}<span className="block font-normal text-muted-foreground">{r.orderNo}</span></td>
                    <td className="min-w-48 break-all font-mono text-xs">{r.skus.join(", ")}</td>
                    <td className="min-w-32">{typeOf(r)}{r.reason && <span className="block text-xs text-muted-foreground">{r.reason}</span>}</td>
                    <td className="whitespace-nowrap">{r.on || "—"}</td>
                    <td className={`whitespace-nowrap font-semibold ${r.scanned ? (r.scanned.damaged ? "text-red-700" : "text-green-800") : "text-muted-foreground"}`}>{r.scanned ? <>{result(r)}<span className="block text-xs font-normal text-muted-foreground">{when(r.scanned.at)}</span></> : "Not yet"}</td>
                    <td className="text-right">{action(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {box}
      </CardContent>
    </Card>
  );
}
