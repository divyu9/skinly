import { useRef, useState } from "react";
import { DownloadIcon, HeartIcon, LoaderIcon, PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { fail } from "./common.tsx";

type Card = { name: string; on: boolean };
type Maker = { customers: () => Card[]; takeFiles: (f: File[]) => Promise<void>; makePdf: () => Promise<Blob> };

/**
 * A thank-you card for every customer on the labels, in the labels' order. The
 * card maker is our own tool (scripts/meesho/copy_card_maker.py) in a frame on
 * this site; the names are read in the browser and never saved or sent.
 */
export function ThankCards({ files }: { files: File[] }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [on, setOn] = useState(false);
  const [names, setNames] = useState<string[] | null>(null);
  const [change, setChange] = useState(false);
  const [busy, setBusy] = useState(false);
  const maker = () => (frame.current?.contentWindow as unknown as { __tycm?: Maker } | null)?.__tycm;
  const readNames = () => setNames((maker()?.customers() || []).filter((c) => c.on).map((c) => c.name));

  const start = async () => {
    try {
      const m = maker();
      if (!m) throw new Error("The card maker did not open. Refresh the page and try again.");
      await m.takeFiles(files);
      // The fonts and the logo load after the page: a PDF made before that has the wrong letters.
      for (let i = 0; i < 90 && frame.current?.contentDocument?.body.classList.contains("loading"); i++) await new Promise((r) => setTimeout(r, 100));
      readNames();
    } catch (e) { fail(e); setNames([]); }
  };
  const make = async (print: boolean) => {
    // Opened on the click itself, or the browser blocks it.
    const tab = print ? window.open("", "_blank") : null;
    setBusy(true);
    try {
      readNames();
      const url = URL.createObjectURL(await maker()!.makePdf());
      if (tab) tab.location.href = url;
      else { const a = document.createElement("a"); a.href = url; a.download = `thank-you-cards-${new Date().toLocaleDateString("en-CA")}.pdf`; a.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
    } catch (e) { tab?.close(); fail(e); } finally { setBusy(false); }
  };

  return (
    <section aria-label="Thank-you cards" className="space-y-3 rounded-xl border-2 p-4">
      <h3 className="flex items-center gap-2 text-lg font-bold"><HeartIcon className="size-5" /> Thank-you cards</h3>
      {!on ? (
        <Button variant="outline" className="h-11" onClick={() => setOn(true)}>Make cards from these labels</Button>
      ) : !names ? <p className="flex items-center gap-2 text-sm"><LoaderIcon className="size-4 animate-spin" /> Reading the names…</p> : (
        <>
          {names.length
            ? <p className="text-sm"><b>{names.length} {names.length === 1 ? "card" : "cards"}</b>, in the order of the labels: {names.map((n) => n || "(no name)").join(", ")}</p>
            : <p className="text-sm">No customer name was found in this PDF. Add names by hand below.</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="h-11" disabled={busy || !names.length} onClick={() => void make(false)}>{busy ? <LoaderIcon className="size-4 animate-spin" /> : <DownloadIcon className="size-4" />} {busy ? "Making…" : "Download PDF"}</Button>
            <Button className="h-11" variant="outline" disabled={busy || !names.length} onClick={() => void make(true)}><PrinterIcon className="size-4" /> Open to print</Button>
            <Button className="h-11" variant="ghost" aria-expanded={change} onClick={() => { readNames(); setChange(!change); }}>{change ? "Done changing" : "Change names or design"}</Button>
          </div>
        </>
      )}
      {/* Kept off the screen, not display:none, until it is needed: the cards are drawn inside it. */}
      {on && <iframe ref={frame} src="/meesho-cards.html" title="Thank-you card maker" onLoad={() => void start()} tabIndex={change ? 0 : -1} aria-hidden={!change}
        className={change ? "h-[80vh] w-full rounded-lg border" : "pointer-events-none fixed -left-[2000px] top-0 h-[800px] w-[1000px]"} />}
    </section>
  );
}
