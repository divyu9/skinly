import { useCallback, useEffect, useRef, useState } from "react";
import { desk } from "./common.tsx";

/**
 * Scanned parcels on their way to the server. The person scanning moves on at
 * once; each parcel is saved behind them, tried again when the connection
 * drops, and kept in this browser until the server has it, so closing the
 * page loses nothing. One that is refused is shown until somebody looks at it.
 */
export type Job = { id: string; label: string; payload: { awb: string; orderNos: string[]; lines: unknown[] }; tries: number };
export type Failed = Job & { error: string };
const KEY = "skinly_meesho_queue";
const load = (): Job[] => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
/** Not an answer about the parcel: the line, the server starting, a timeout. */
const passing = (e: any) => /unavailable|deadline|internal|unknown|network|cancelled|aborted/i.test(String(e?.code || "")) || !e?.code;

export function useSaveQueue(onDrained: () => void, onFail: (f: Failed) => void) {
  const jobs = useRef<Job[]>([]);
  const active = useRef(new Set<string>());
  const resumed = useRef(new Set<string>());
  const [waiting, setWaiting] = useState(0);
  const [failed, setFailed] = useState<Failed[]>([]);
  const cbs = useRef({ onDrained, onFail });
  cbs.current = { onDrained, onFail };

  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(jobs.current)); } catch { /* full */ } setWaiting(jobs.current.length); };
  const pump = useCallback(() => {
    for (const j of jobs.current) {
      if (active.current.size >= 3) return;
      if (active.current.has(j.id)) continue;
      active.current.add(j.id);
      const drop = () => { jobs.current = jobs.current.filter((x) => x.id !== j.id); };
      desk("saveReturn", j.payload).then(drop, async (e: any) => {
        // Tried before and it had gone through: the answer was lost, not the parcel.
        if (/already-exists/.test(String(e?.code || "")) && (j.tries > 0 || resumed.current.has(j.id))) { drop(); return; }
        if (passing(e) && j.tries < 6) { j.tries++; await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** j.tries))); return; }
        drop();
        const f = { ...j, error: e?.message || "Not saved" };
        setFailed((x) => [...x, f]);
        cbs.current.onFail(f);
      }).finally(() => {
        active.current.delete(j.id);
        keep();
        if (jobs.current.length) pump(); else cbs.current.onDrained();
      });
    }
  }, []);
  const add = useCallback((label: string, payload: Job["payload"]) => {
    jobs.current.push({ id: crypto.randomUUID(), label, payload, tries: 0 });
    keep(); pump();
  }, [pump]);
  const retry = useCallback((f: Failed) => { setFailed((x) => x.filter((y) => y.id !== f.id)); add(f.label, f.payload); }, [add]);
  const dismiss = useCallback((f: Failed) => setFailed((x) => x.filter((y) => y.id !== f.id)), []);

  useEffect(() => {
    jobs.current = load();
    jobs.current.forEach((j) => resumed.current.add(j.id));
    setWaiting(jobs.current.length);
    pump();
  }, [pump]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (jobs.current.length) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  return { add, waiting, failed, retry, dismiss };
}
export type SaveQueue = ReturnType<typeof useSaveQueue>;
