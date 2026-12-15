import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";

/**
 * The phone's camera as a barcode scanner. Chrome on Android reads barcodes by
 * itself (BarcodeDetector); an iPhone can't, so there zxing does it. One read
 * closes it.
 */
export function Scanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const done = useRef(onCode);
  done.current = onCode;

  useEffect(() => {
    let alive = true;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopZxing: (() => void) | null = null;
    // The AWB, not the other barcodes or the address QR a label can carry.
    const take = (raw: string) => {
      const code = raw.trim().toUpperCase();
      if (!alive || !/^[A-Z0-9_-]{8,40}$/.test(code) || (code.match(/\d/g) || []).length < 6) return;
      alive = false;
      navigator.vibrate?.(80);
      done.current(code);
    };
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (!alive || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current.srcObject = stream;
        await video.current.play();
        const BD = (window as any).BarcodeDetector;
        const formats: string[] = BD ? await BD.getSupportedFormats().catch(() => []) : [];
        if (formats.includes("code_128")) {
          const detector = new BD({ formats: formats.filter((f) => ["code_128", "code_39", "itf", "qr_code"].includes(f)) });
          const tick = async () => {
            if (!alive || !video.current) return;
            try { for (const b of await detector.detect(video.current)) take(String(b.rawValue || "")); } catch { /* next frame */ }
            if (alive) timer = window.setTimeout(tick, 150);
          };
          void tick();
        } else {
          const { BrowserMultiFormatReader } = await import("@zxing/browser");
          if (!alive || !video.current) return;
          const controls = await new BrowserMultiFormatReader().decodeFromVideoElement(video.current, (r) => { if (r) take(r.getText()); });
          stopZxing = () => controls.stop();
          if (!alive) controls.stop();
        }
      } catch (e: any) {
        if (alive) setError(e?.name === "NotAllowedError" ? "Camera permission is off. Allow the camera for this site, or type the AWB." : "Could not open the camera. Type the AWB instead.");
      }
    })();
    return () => { alive = false; window.clearTimeout(timer); stopZxing?.(); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  return (
    <div className="space-y-2">
      {error ? <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p> : (
        <div className="relative overflow-hidden rounded-xl bg-black">
          <video ref={video} playsInline muted className="max-h-[50vh] w-full object-cover" />
          <div className="pointer-events-none absolute inset-x-6 top-1/2 h-0.5 bg-red-500" />
        </div>
      )}
      <Button variant="outline" className="w-full" onClick={onClose}>Close camera</Button>
    </div>
  );
}
