import { useCallback, useEffect, useRef, useState } from "react";
import { deleteDoc, doc, onSnapshot, setDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase-db";

/**
 * A phone as the computer's scanner. The computer makes a session under a
 * random id and shows it as a QR code; the phone that opens it sends each
 * code it reads, the computer looks it up, saves, and answers. Both talk to
 * Firestore, so they need the internet and not the same Wi-Fi, and the phone
 * needs no login (firestore.rules, meeshoScanners).
 */
export type Scan = { act: "hello" | "find" | "good" | "damaged"; code: string; at: number };
export type Answer = { code: string; state: "found" | "missing" | "returned" | "saved" | "error"; skus: string[]; name: string; text: string; at: number; late?: boolean };
const KEY = "skinly_meesho_scanner", HOURS = 12;
const ref = (id: string) => doc(db, "meeshoScanners", id);
export const isSession = (id: string) => /^[a-f0-9]{32}$/.test(id);

/** The computer's side. `onScan` runs for every code the phone sends, once. */
export function useRemoteHost(onScan: (s: Scan) => void) {
  const [id, setId] = useState<string | null>(() => {
    try { const s = JSON.parse(localStorage.getItem(KEY) || "null"); return s && s.until > Date.now() && isSession(s.id) ? s.id : null; } catch { return null; }
  });
  const [connected, setConnected] = useState(false);
  const cb = useRef(onScan);
  cb.current = onScan;

  useEffect(() => {
    if (!id) return;
    let seen = -1;
    return onSnapshot(ref(id), (d) => {
      const x = d.data() as any;
      if (!x) { setConnected(false); return; }
      const s = x.scan as Scan | undefined;
      // What was there before this page opened has been dealt with (or is stale).
      if (seen < 0) { seen = s?.at || 0; if (s) setConnected(true); return; }
      if (!s || s.at === seen) return;
      seen = s.at;
      setConnected(true);
      if (s.act !== "hello") cb.current(s);
    }, () => { setId(null); setConnected(false); });
  }, [id]);

  const start = useCallback(async () => {
    if (id) return id;
    const n = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const until = Date.now() + HOURS * 3600_000;
    await setDoc(ref(n), { createdAt: Date.now(), expiresAt: until });
    localStorage.setItem(KEY, JSON.stringify({ id: n, until }));
    setId(n);
    return n;
  }, [id]);
  const stop = useCallback(() => {
    if (id) void deleteDoc(ref(id)).catch(() => {});
    localStorage.removeItem(KEY);
    setId(null); setConnected(false);
  }, [id]);
  const answer = useCallback((a: Omit<Answer, "at">) => { if (id) void updateDoc(ref(id), { answer: { ...a, at: Date.now() } }).catch(() => {}); }, [id]);
  return { id, connected, start, stop, answer };
}

/** The phone's side. */
export function useRemotePhone(id: string, onAnswer: (a: Answer) => void) {
  const [state, setState] = useState<"connecting" | "on" | "gone">("connecting");
  const cb = useRef(onAnswer);
  cb.current = onAnswer;
  const send = useCallback((act: Scan["act"], code = "") => updateDoc(ref(id), { scan: { act, code, at: Date.now() } }), [id]);
  useEffect(() => {
    if (!isSession(id)) { setState("gone"); return; }
    let seen = -1;
    const off = onSnapshot(ref(id), (d) => {
      const x = d.data() as any;
      if (!x || x.expiresAt < Date.now()) { setState("gone"); return; }
      setState("on");
      const a = x.answer as Answer | undefined;
      if (seen < 0) { seen = a?.at || 0; return; }
      if (a && a.at !== seen) { seen = a.at; cb.current(a); }
    }, () => setState("gone"));
    void send("hello").catch(() => setState("gone"));
    return off;
  }, [id, send]);
  return { state, send };
}
