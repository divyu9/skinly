import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ImageOffIcon, LoaderIcon, UploadIcon } from "lucide-react";
import { sizedImage } from "@/lib/image-cdn";
import { cn } from "@/lib/utils.ts";

export async function desk(action: string, data: Record<string, unknown> = {}) {
  const [{ functions }, { httpsCallable }] = await Promise.all([import("@/lib/firebase"), import("firebase/functions")]);
  return (await httpsCallable(functions, "meeshoDesk", { timeout: 120_000 })({ action, ...data })).data as any;
}
/** What a list showed last, so it shows again at once while the new one is read. Gone when the page is closed. */
export const lastSeen = new Map<string, any>();
export const fail = (e: any) => toast.error(e?.message || "Something went wrong");
export const when = (t: number) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export function Photo({ src, className = "size-16" }: { src?: string; className?: string }) {
  return src
    ? <img src={sizedImage(src, 480)} alt="" loading="lazy" className={`${className} shrink-0 rounded-lg border bg-muted object-contain`} />
    : <span className={`${className} grid shrink-0 place-items-center rounded-lg border bg-muted`}><ImageOffIcon className="size-5 text-muted-foreground" /></span>;
}

/** Click to choose, or drop files on it (the computer). */
export function DropZone({ accept, multiple, busy, onFiles, children }: { accept: string; multiple?: boolean; busy: boolean; onFiles: (f: File[]) => void; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <label
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) onFiles([...e.dataTransfer.files].slice(0, multiple ? undefined : 1)); }}
      className={cn("flex min-h-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed p-5 text-center focus-within:ring-2 focus-within:ring-ring hover:bg-muted/50", over && "border-brand bg-brand/10")}>
      {busy ? <LoaderIcon className="size-6 animate-spin" /> : <UploadIcon className="size-6" />}
      {children}
      <input type="file" multiple={multiple} accept={accept} className="sr-only" disabled={busy} onChange={(e) => { const f = [...(e.target.files || [])]; e.target.value = ""; if (f.length) onFiles(f); }} />
    </label>
  );
}

/** A phone or tablet: no keyboard popping up by itself, camera first. */
export const isTouch = () => window.matchMedia("(pointer: coarse)").matches;
