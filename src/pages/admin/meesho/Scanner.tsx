import { useEffect, useRef, useState } from "react";
import { FlashlightIcon } from "lucide-react";

/**
 * The phone's camera as a barcode scanner. Chrome on Android reads barcodes by
 * itself (BarcodeDetector); an iPhone can't, so there zxing does it. The
 * camera stays on while `active` is false (a parcel is being decided), so the
 * next scan starts at once; each time it turns true, one code is read.
 */
export function Scanner({ active = true, onCode, className = "h-[55dvh]" }: { active?: boolean; onCode: (code: string) => void; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const [error, setError] = useState("");
  const [torch, setTorch] = useState<boolean | null>(null); // null: this phone has none
  const cb = useRef(onCode);
  cb.current = onCode;
  const armed = useRef(active);
  useEffect(() => { armed.current = active; }, [active]);
  const last = useRef({ code: "", at: 0 });

  useEffect(() => {
    let alive = true;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopZxing: (() => void) | null = null;
    // The AWB, not the other barcodes or the address QR a label can carry.
    const take = (raw: string) => {
      const code = raw.trim().toUpperCase();
      if (!alive || !armed.current || !/^[A-Z0-9_-]{8,40}$/.test(code) || (code.match(/\d/g) || []).length < 6) return;
      // The parcel just done may still be in front of the camera.
      if (code === last.current.code && Date.now() - last.current.at < 3000) { last.current.at = Date.now(); return; }
      last.current = { code, at: Date.now() };
      armed.current = false;
      cb.current(code);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (!alive || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
        track.current = stream.getVideoTracks()[0];
        if ((track.current.getCapabilities?.() as any)?.torch) setTorch(false);
        video.current.srcObject = stream;
        await video.current.play();
        const BD = (window as any).BarcodeDetector;
        const formats: string[] = BD ? await BD.getSupportedFormats().catch(() => []) : [];
        if (formats.includes("code_128")) {
          const detector = new BD({ formats: formats.filter((f) => ["code_128", "code_39", "itf", "qr_code"].includes(f)) });
          const tick = async () => {
            if (!alive || !video.current) return;
            if (armed.current) try { for (const b of await detector.detect(video.current)) take(String(b.rawValue || "")); } catch { /* next frame */ }
            if (alive) timer = window.setTimeout(tick, 120);
          };
          void tick();
        } else {
          const { BrowserMultiFormatReader } = await import("@zxing/browser");
          if (!alive || !video.current) return;
          const controls = await new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 120 }).decodeFromVideoElement(video.current, (r) => { if (r) take(r.getText()); });
          stopZxing = () => controls.stop();
          if (!alive) controls.stop();
        }
      } catch (e: any) {
        if (alive) setError(e?.name === "NotAllowedError" ? "The camera is blocked. Allow the camera for this site in the browser's settings, then open this again." : "Could not open the camera. Type the AWB instead.");
      }
    })();
    return () => { alive = false; window.clearTimeout(timer); stopZxing?.(); stream?.getTracks().forEach((t) => t.stop()); track.current = null; };
  }, []);

  const light = () => {
    const on = !torch;
    void track.current?.applyConstraints({ advanced: [{ torch: on } as any] }).then(() => setTorch(on)).catch(() => setTorch(null));
  };

  if (error) return <p role="alert" className="rounded-xl border-2 border-red-600 bg-red-50 p-4 font-medium text-red-800">{error}</p>;
  return (
    <div className={`relative overflow-hidden rounded-xl bg-black ${className}`}>
      <video ref={video} playsInline muted className="size-full object-cover" />
      {active && <>
        <div className="pointer-events-none absolute inset-x-[8%] top-1/2 h-32 -translate-y-1/2 rounded-xl border-4 border-white/90" />
        <p className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-sm font-semibold text-white [text-shadow:0_1px_3px_#000]">Hold the AWB barcode inside the box</p>
      </>}
      {torch !== null && (
        <button type="button" onClick={light} aria-pressed={torch} aria-label="Phone light"
          className={`absolute right-3 top-3 grid size-12 place-items-center rounded-full ${torch ? "bg-white text-black" : "bg-black/60 text-white"}`}><FlashlightIcon className="size-5" /></button>
      )}
    </div>
  );
}
