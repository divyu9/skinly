import { gunzipSync, gzipSync } from "zlib";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import { HttpsError } from "firebase-functions/v1/https";
import { requireAdmin } from "./auth";
import { isBuyable } from "./clearance";
import { materialDemand, syncStockForDesign } from "./materials";

/**
 * Admin › Meesho: which SKU went out in which parcel, and what came back.
 *
 * A Meesho label's barcode is only the AWB. The label PDF prints the AWB and
 * the SKU together, so the admin uploads the day's labels and the page reads
 * them in the browser (customer names and addresses never leave it). A parcel
 * that comes back is then known from its AWB alone.
 *
 * A returned skin is already cut for one phone: it is never added to the
 * design's sheets or roll, which would sell it for any model. It is one
 * `meeshoPieces` document, offered in two places at once:
 *   - Meesho: the stock sheet the page makes gives that exact SKU +1;
 *   - goskinly.com/clearance: a `clearanceItems` piece with the model fixed.
 * Sold on Clearance, the next sheet takes the 1 off Meesho. Sold on Meesho
 * (its label is uploaded), the piece leaves Clearance and the packer is told
 * to send it instead of cutting a new one.
 *
 * Any other phone skin in a label is cut from the shelf, so its sheet or roll
 * comes off the website's stock (settings/meesho.drawStock), as for an order
 * placed on goskinly.com.
 *
 *   meeshoShipments/{AWB}  { awb, lines: [{ sku, qty, orderNo }], orderNos[], returnAwb?, old? (not a new sale),
 *                            ret: { state: delivered | transit, type: customer | rto, reason, on } from Meesho's returns list,
 *                            look[]: what each line is (Look), worked out once, so a scan needs no server,
 *                            updatedAt: moves when anything here changes, for the page's own copy,
 *                            sale: { on: "2026-12-07", amount, pay: cod | prepaid, courier } from the label's invoice half,
 *                            page (file and page of the label), readyPieces[], createdAt }
 *   meeshoReturns/{AWB or order no}  one scanned parcel, so it can't be counted twice
 *   meeshoPieces/{id}  { sku, design, finish, brand, model, image, productId, status: ready | sold_meesho |
 *                        damaged | removed, meesho (offer it there), onMeesho (counted in the last sheet
 *                        uploaded), clearanceItemId, awb, orderNo, scannedAt }
 *   meeshoLinks/skus   { json: {"878607436": ["M-96", "Realme C65"]} }: what a SKU that is only a number is
 *                      (one document: there are ~2,200 of them). ["-", ""] means not a phone skin.
 *   meeshoScanners/{id}  a phone paired as the computer's scanner; used by the browsers only (firestore.rules)
 *   meeshoStock/{state, f0, f1…}  Meesho's inventory file (in parts: a document holds 1 MB) and what the
 *                      sheets uploaded since have changed, so every browser makes the same sheet
 *   meeshoStock/orders  Meesho's orders files, for Insights
 *   settings/meesho    { clearanceOn, priceMatte, price3d, drawStock, keepEach (stock shown on each phone on Meesho) }
 *
 * All but the scanners is read and written here only; firestore.rules has no
 * rule for these collections, so the client can't reach them.
 */

const DEFAULTS = { clearanceOn: true, drawStock: true, priceMatte: 99, price3d: 149, keepEach: 2 };
/** Less roll than this (metres) doesn't make a phone skin. */
const ROLL_EMPTY_M = 0.2;

const db = () => admin.firestore();
const cleanAwb = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40);
const cleanOrder = (v: unknown) => String(v ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
const cleanSku = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
export const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");

/** Meesho gave some listings a bare number for a SKU; the admin (or the inventory file's product names) says what it is. */
const isNumber = (sku: string) => /^\d{5,}$/.test(sku.trim());
let links = new Map<string, [string, string]>();
let linksAt = 0;
const linksRef = () => db().collection("meeshoLinks").doc("skus");
async function loadLinks() {
  const d = (await linksRef().get()).data() as any;
  links = new Map(Object.entries(JSON.parse(d?.json || "{}"))) as typeof links;
  linksAt = Number(d?.updatedAt) || 0;
}
async function saveLinks(data: any) {
  const add = Object.entries(data?.links || {}).slice(0, 5000)
    .map(([sku, v]: [string, any]) => [cleanSku(sku), String(v?.[0] || "").trim().toUpperCase(), String(v?.[1] || "").trim().slice(0, 60)] as const)
    .filter(([sku, design]) => isNumber(sku) && (design === "-" || /^[A-Z]{1,2}-\d{1,4}$/.test(design)));
  if (!add.length) throw new HttpsError("invalid-argument", "Nothing to link");
  await db().runTransaction(async (tx) => {
    const cur = JSON.parse(((await tx.get(linksRef())).data() as any)?.json || "{}");
    for (const [sku, design, device] of add) cur[sku] = [design, device];
    tx.set(linksRef(), { json: JSON.stringify(cur), updatedAt: Date.now() });
  });
  await loadLinks();
  return { ok: true, links: Object.fromEntries(links), linksAt };
}

/** "GS5-M-76-Motorola-Edge-50-Fusion" → design M-76, device "Motorola-Edge-50-Fusion". Null: not a skin of ours. */
export function parseSku(raw: string): { design: string; device: string } | null {
  const l = links.get(raw.trim());
  if (l) return l[0] === "-" ? null : { design: l[0], device: l[1] || "?" };
  const m = /^(?:(?:GS\d?|SK)-)?([A-Z]{1,2}-\d{1,4})-(.+)$/i.exec(raw.trim());
  return m ? { design: m[1].toUpperCase(), device: m[2] } : null;
}
const sameKey = (sku: string) => { const p = parseSku(sku); return p && p.device !== "?" ? `${p.design}|${norm(p.device)}` : norm(sku); };

type Model = { id: string; brand: string; model: string };
const BRANDS = ["Samsung", "iQOO", "One Plus", "Infinix", "Tecno", "Honor", "Oppo", "Motorola", "Xiaomi", "HUAWEI", "HMD", "Vivo", "Poco",
  "Lava", "Google", "Realme", "AI+", "Itel", "Apple", "Acer", "Asus", "Nothing", "Zte", "LG", "Lenovo", "CMF", "Sony", "Micromax"];
// Kept for the life of the function instance: the list is ~2,800 documents.
const modelCache = new Map<string, Promise<Model[]>>();
function modelsOf(brand: string | null): Promise<Model[]> {
  const key = brand || "*";
  let p = modelCache.get(key);
  if (!p) {
    let q: admin.firestore.Query = db().collection("supportedModels").where("category", "==", "phone");
    if (brand) q = q.where("brandName", "==", brand);
    p = q.get().then((s) => s.docs.filter((d) => { const x = d.data() as any; return x.isActive !== false && !x.mergedInto; })
      .map((d) => ({ id: d.id, brand: String((d.data() as any).brandName || ""), model: String((d.data() as any).modelName || "") })));
    p.catch(() => modelCache.delete(key));
    modelCache.set(key, p);
  }
  return p;
}

/** The phones a SKU's device part can mean: one when it names the brand, sometimes several when it doesn't ("13-5G"). */
export function matchModels(device: string, models: Model[]): Model[] {
  const want = norm(device);
  const names = (m: Model) => {
    const b = norm(m.brand), n = norm(m.model);
    const bare = n.startsWith(b) ? n.slice(b.length) : n;
    const out = [n, bare, b + bare];
    if (b === "samsung") { const g = bare.replace(/^galaxy/, ""); out.push(g, `galaxy${g}`, `samsung${g}`, `samsunggalaxy${g}`); }
    if (b === "apple") { const g = bare.replace(/^iphone/, ""); out.push(g, `iphone${g}`, `apple${g}`, `appleiphone${g}`); }
    return out;
  };
  const exact = models.filter((m) => names(m).includes(want));
  if (exact.length) return exact;
  const loose = (s: string) => s.replace(/[45]g$/, "");
  return models.filter((m) => names(m).some((n) => loose(n) === loose(want)));
}
async function deviceOf(raw: string): Promise<Model[]> {
  // "Oppo-Oppo-A79-5G": some SKUs carry the brand twice.
  const full = norm(raw);
  const brand = BRANDS.find((b) => full.startsWith(norm(b)));
  const b = norm(brand);
  const device = b && full.startsWith(b + b) ? full.slice(b.length) : full;
  if (brand) { const hit = matchModels(device, await modelsOf(brand)); if (hit.length) return hit; }
  return matchModels(device, await modelsOf(null));
}

/** The listing a design sells as on a phone of this brand, and its price. */
async function listingOf(design: string, brand: string) {
  let vs = (await db().collection("variants").where("sku", "==", design).limit(5).get()).docs;
  if (!vs.length) vs = (await db().collection("variants").where("sku", ">=", `${design}-`).where("sku", "<", `${design}-`).limit(80).get()).docs;
  if (!vs.length) return null;
  const ids = [...new Set(vs.map((d) => String((d.data() as any).productId || "")).filter(Boolean))];
  if (!ids.length) return null;
  const ps = (await db().getAll(...ids.map((id) => db().doc(`products/${id}`)))).filter((d) => d.exists).map((d) => ({ id: d.id, ...(d.data() as any) }));
  const fits = (p: any) => {
    const only = (p.modelBrands || []).map(norm), not = (p.modelBrandsExclude || []).map(norm);
    return (!only.length || only.includes(norm(brand))) && !not.includes(norm(brand));
  };
  const phone = ps.filter((p) => p.gadgetCategory === "phone" && p.productCategory === "skin");
  const p = phone.find((x) => x.status === "active" && fits(x)) || phone.find(fits) || phone[0];
  if (!p) return null;
  const v = vs.map((d) => d.data() as any).find((x) => x.productId === p.id);
  return {
    productId: p.id, title: String(p.title || ""), slug: String(p.slug || ""),
    image: String((p.images || []).map((i: any) => (typeof i === "string" ? i : i?.url)).find(Boolean) || ""),
    finish: p.finishType === "embossed" ? "3D" : "Matte",
    variant: String(v?.title || "Default"), price: Number(v?.price) || 0,
  };
}

async function stockOf(design: string) {
  const c = (await db().collection("cutoutInventory").where("cutoutNumber", "==", design).limit(1).get()).docs[0];
  if (c) { const x = c.data() as any; return { name: String(x.designName || ""), finish: /3d|textur|emboss/i.test(String(x.finish || "")) ? "3D" : "Matte", left: Number(x.sheetsAvailable) || 0, empty: !(Number(x.sheetsAvailable) > 0) }; }
  const r = (await db().collection("rollInventory").where("rNumber", "==", design).limit(1).get()).docs[0];
  if (r) { const x = r.data() as any; return { name: String(x.designName || ""), finish: /3d|textur|emboss/i.test(String(x.finish || "")) ? "3D" : "Matte", left: Number(x.metersAvailable) || 0, empty: !(Number(x.metersAvailable) > ROLL_EMPTY_M) }; }
  return null;
}

async function settings() {
  const s = ((await db().doc("settings/meesho").get()).data() || {}) as any;
  return {
    clearanceOn: typeof s.clearanceOn === "boolean" ? s.clearanceOn : DEFAULTS.clearanceOn,
    drawStock: typeof s.drawStock === "boolean" ? s.drawStock : DEFAULTS.drawStock,
    keepEach: Number(s.keepEach) >= 1 ? Number(s.keepEach) : DEFAULTS.keepEach,
    priceMatte: Number(s.priceMatte) > 0 ? Number(s.priceMatte) : DEFAULTS.priceMatte,
    price3d: Number(s.price3d) > 0 ? Number(s.price3d) : DEFAULTS.price3d,
  };
}

/** What a SKU is: design, phone, picture on that phone, listing and prices. */
async function describe(sku: string, modelId?: string) {
  const p = parseSku(sku);
  if (!p) return { sku, design: "", name: "", finish: "", brand: "", model: "", image: "", candidates: [] as Model[], known: false, ask: isNumber(sku) && !links.has(sku.trim()) };
  const [all, stock, set] = await Promise.all([deviceOf(p.device), stockOf(p.design), settings()]);
  const picked = modelId ? all.find((m) => m.id === modelId) : undefined;
  const one = picked || (all.length === 1 ? all[0] : undefined);
  const [listing, mock] = await Promise.all([
    listingOf(p.design, one?.brand || ""),
    one ? db().collection("mockups").where("supportedModelId", "==", one.id).where("sku", "==", p.design).limit(1).get() : Promise.resolve(null),
  ]);
  const finish = stock?.finish || listing?.finish || "Matte";
  return {
    sku, design: p.design, name: stock?.name || listing?.title || p.design, finish,
    brand: one?.brand || "", model: one?.model || "", modelId: one?.id || "",
    image: String((mock?.docs[0]?.data() as any)?.cloudinaryUrl || listing?.image || ""),
    candidates: one ? [] : all.slice(0, 12), known: true,
    listing, designEmpty: stock ? stock.empty : null,
    clearancePrice: finish === "3D" ? set.price3d : set.priceMatte,
  };
}

/** A Clearance piece is free to take off sale: not sold, and no checkout is holding it. */
const clearanceFree = (c: any) => !c || c.status === "removed" || c.status === "draft" || isBuyable(c);

/**
 * Skins cut for Meesho orders come off the website's stock. The listings are
 * recounted once for the whole upload: `_move.synced` tells stockHistory.ts
 * not to do it again per design, which reads the full catalogue each time.
 */
async function drawStock(cut: Array<{ sku: string; qty: number }>) {
  const byDesign = new Map<string, number>();
  for (const c of cut) { const p = parseSku(c.sku); if (p) byDesign.set(p.design, (byDesign.get(p.design) || 0) + c.qty); }
  const items: Array<{ productId: string; variant: string; quantity: number }> = [];
  const unresolved: string[] = [];
  for (const [design, quantity] of byDesign) {
    const l = await listingOf(design, "");
    if (l) items.push({ productId: l.productId, variant: l.variant, quantity }); else unresolved.push(design);
  }
  if (!items.length) return { taken: [], unresolved };
  const demand = await materialDemand(db(), items);
  const entries = [...demand.wanted.values()];
  const taken = entries.length ? await db().runTransaction(async (tx) => {
    const refs = entries.map((e) => db().collection(e.collection).doc(e.docId));
    const snaps: any[] = [];
    for (const ref of refs) snaps.push(await tx.get(ref));
    return entries.map((e, i) => {
      const field = e.unit === "sheets" ? "sheetsAvailable" : "metersAvailable";
      const before = Number(snaps[i].data()?.[field]) || 0;
      const after = Math.max(0, Number((before - e.amount).toFixed(4)));
      if (after !== before) tx.update(refs[i], { [field]: after, updatedAt: Date.now(), _move: { id: `meesho-${refs[i].id}-${Date.now()}`, reason: "meesho", synced: true } });
      return { code: e.code, unit: e.unit, before, after, short: e.amount > before };
    });
  }) : [];
  await syncStockForDesign(db(), taken.filter((t) => t.after !== t.before).map((t) => t.code));
  return { taken, unresolved: [...unresolved, ...demand.unresolved] };
}

const cleanSale = (s: any) => ({
  on: /^20\d{2}-\d{2}-\d{2}$/.test(String(s?.on || "")) ? String(s.on) : "", amount: Math.max(0, Math.min(1e6, Number(s?.amount) || 0)),
  pay: s?.pay === "cod" ? "cod" : s?.pay === "prepaid" ? "prepaid" : "", courier: String(s?.courier || "").replace(/[^A-Za-z ]/g, "").slice(0, 30),
});
const cleanRet = (r: any) => ({
  state: r?.state === "delivered" ? "delivered" : r?.state === "transit" ? "transit" : "",
  type: r?.type === "customer" ? "customer" : r?.type === "rto" ? "rto" : "",
  reason: String(r?.reason || "").trim().slice(0, 160), on: String(r?.on || "").trim().slice(0, 30),
});

type Look = { sku: string; name: string; design: string; finish: string; brand: string; model: string; modelId: string; image: string; known: boolean; listed: boolean; candidates: Model[] };
const lookCache = new Map<string, Promise<Look | null>>();
function lookAt(sku: string): Promise<Look | null> {
  let p = lookCache.get(sku);
  if (!p) {
    p = describe(sku).then((d: any) => (d.ask ? null : {
      sku, name: d.name || "", design: d.design || "", finish: d.finish || "", brand: d.brand || "", model: d.model || "", modelId: d.modelId || "",
      image: d.image || "", known: d.known === true, listed: !!d.listing, candidates: d.candidates || [],
    }));
    p.then((l) => { if (!l) lookCache.delete(sku); }, () => lookCache.delete(sku));
    lookCache.set(sku, p);
  }
  return p;
}
/** Works out what the parcels without it look like, and keeps it on them. Some are left for the next call when there are many. */
async function fillLooks(ships: any[]) {
  const bare = ships.filter((x) => !x.look && x.lines?.length).slice(0, 120);
  for (let i = 0; i < bare.length; i += 12) {
    await Promise.all(bare.slice(i, i + 12).map(async (x) => {
      try {
        const look = await Promise.all(x.lines.map((l: any) => lookAt(l.sku)));
        if (look.some((l) => !l)) return; // a number nobody has linked yet
        x.look = look;
        await db().collection("meeshoShipments").doc(x.awb).update({ look, updatedAt: Date.now() });
      } catch (e: any) { console.warn("[meesho] look of", x.awb, e?.message || e); }
    }));
  }
}

/**
 * The page's own copy of the parcels, so a scan answers at once. The first
 * call brings the last 60 days; later ones only what changed since.
 */
async function scanIndex(data: any) {
  const now = Date.now(), since = Number(data?.since) || 0;
  const col = db().collection("meeshoShipments");
  const [ships, rets] = await Promise.all([
    since ? col.where("updatedAt", ">", since).limit(3000).get() : col.where("createdAt", ">", now - 60 * 86400_000).limit(5000).get(),
    db().collection("meeshoReturns").where("at", ">", since || now - 60 * 86400_000).limit(5000).get(),
  ]);
  const list = ships.docs.map((d) => d.data() as any);
  await fillLooks(list);
  return {
    // A little overlap: another device may have been writing while this was read.
    at: now - 10_000, full: !since,
    parcels: list.map((x) => ({ awb: x.awb, orderNos: x.orderNos || [], lines: x.lines || [], look: x.look || null, ret: x.ret || null, sale: x.sale || null, returnAwb: x.returnAwb === true, addedAt: Number(x.createdAt) || 0 })),
    done: rets.docs.map((d) => ({ key: d.id, at: Number((d.data() as any).at) || 0, how: (d.data() as any).how || "" })),
  };
}

/** Every return Meesho lists, and whether it was scanned here: a delivered one that wasn't is a missing parcel. */
async function expectedReturns() {
  const ships = (await db().collection("meeshoShipments").where("ret.state", "in", ["delivered", "transit"]).limit(2000).get()).docs.map((d) => d.data() as any);
  await fillLooks(ships);
  const keys = [...new Set(ships.map((x) => returnKey(x.awb, x.orderNos)))];
  const seen = new Map<string, any>();
  for (let i = 0; i < keys.length; i += 300) {
    (await db().getAll(...keys.slice(i, i + 300).map((k) => db().collection("meeshoReturns").doc(k)))).forEach((d) => { if (d.exists) seen.set(d.id, d.data()); });
  }
  return {
    list: ships.map((x) => {
      const s = seen.get(returnKey(x.awb, x.orderNos));
      return { awb: x.awb, orderNo: x.orderNos?.[0] || "", item: x.look?.[0] || null, sku: x.lines?.[0]?.sku || "", skus: (x.lines || []).map((l: any) => (l.qty > 1 ? `${l.sku} × ${l.qty}` : l.sku)), ...x.ret, scanned: s ? { at: s.at, good: Number(s.good) || 0, damaged: Number(s.damaged) || 0, how: s.how || "" } : null };
    }),
  };
}

/**
 * A return that is accounted for with no piece to sell: repacked for another
 * order before it was ever scanned here ("sent"), or thrown away ("thrown").
 * `undo` puts it back on the list.
 */
async function markGone(data: any, uid: string) {
  const awb = cleanAwb(data?.awb);
  const ship = awb ? ((await db().collection("meeshoShipments").doc(awb).get()).data() as any) : null;
  if (!ship?.ret) throw new HttpsError("not-found", "That parcel is not in the returns list");
  const ref = db().collection("meeshoReturns").doc(returnKey(ship.awb, ship.orderNos));
  await db().runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() as any;
    if (data?.undo === true) {
      if (cur && !cur.how) throw new HttpsError("failed-precondition", "That parcel was scanned, so there is nothing to undo");
      if (cur) tx.delete(ref);
      return;
    }
    if (cur) throw new HttpsError("already-exists", cur.how ? "Already marked" : "That parcel was already scanned as a return");
    tx.set(ref, { awb, orderNos: ship.orderNos || [], pieces: 0, good: 0, damaged: 0, how: data?.how === "thrown" ? "thrown" : "sent", at: Date.now(), by: uid });
  });
  return { ok: true };
}

async function importLabels(data: any, uid: string) {
  const rows: any[] = Array.isArray(data?.labels) ? data.labels.slice(0, 400) : [];
  const recordOnly = data?.recordOnly === true;
  const returnAwb = data?.source === "returns_report";
  const labels = new Map<string, Array<{ sku: string; qty: number; orderNo: string }>>();
  const sales = new Map<string, any>();
  const pages = new Map<string, string>(), rets = new Map<string, any>();
  for (const r of rows) {
    const awb = cleanAwb(r?.awb);
    const lines = (Array.isArray(r?.lines) ? r.lines : []).map((l: any) => ({
      sku: cleanSku(l?.sku), qty: Math.max(1, Math.min(50, Math.floor(Number(l?.qty) || 1))), orderNo: cleanOrder(l?.orderNo),
    })).filter((l: any) => l.sku);
    if (awb.length >= 8 && lines.length) { labels.set(awb, lines); pages.set(awb, String(r?.page || "").slice(0, 160)); if (returnAwb) rets.set(awb, cleanRet(r?.ret)); else sales.set(awb, cleanSale(r?.sale)); }
  }
  if (!labels.size) throw new HttpsError("invalid-argument", "No label with an AWB and a SKU was found");

  const ask = [...new Set([...labels.values()].flat().map((l) => l.sku).filter((x) => isNumber(x) && !links.has(x)))];
  if (ask.length) throw new HttpsError("failed-precondition", `Say what these SKUs are first: ${ask.slice(0, 5).join(", ")}`);

  let added = 0, already = 0;
  const use: Array<{ awb: string; orderNo: string; sku: string; piece: string; image: string }> = [];
  const ready = recordOnly || returnAwb ? [] : (await db().collection("meeshoPieces").where("status", "==", "ready").get()).docs;
  const taken = new Set<string>();
  const cut: Array<{ sku: string; qty: number }> = [];
  for (const [awb, lines] of labels) {
    const ref = db().collection("meeshoShipments").doc(awb);
    try {
      await ref.create({ awb, lines, orderNos: lines.map((l) => l.orderNo).filter(Boolean), ...(returnAwb ? { returnAwb: true, ret: rets.get(awb) } : {}), ...(recordOnly ? { old: true } : {}), ...(returnAwb ? {} : { sale: sales.get(awb) }), page: pages.get(awb) || "", createdAt: Date.now(), updatedAt: Date.now(), createdBy: uid });
    } catch (e: any) {
      // Uploaded before (gRPC 6 = already exists): its ready piece was decided then.
      if (e?.code !== 6) throw e;
      already++;
      // The returns list again: the parcel has moved on (in transit, then delivered), or went out with a label uploaded here.
      if (returnAwb) await ref.update({ ret: rets.get(awb), updatedAt: Date.now() });
      else {
        // In the returns list first, and now its own label: it is a sale too.
        const had = (await ref.get()).data() as any;
        if (!had?.sale?.on) await ref.update({ sale: sales.get(awb), ...(had?.returnAwb ? { returnAwb: admin.firestore.FieldValue.delete(), old: true } : {}), updatedAt: Date.now() });
      }
      continue;
    }
    added++;
    const used: string[] = [];
    for (const l of lines) {
      const had = used.length;
      for (let n = 0; n < l.qty; n++) {
        for (const d of ready) {
          if (taken.has(d.id) || sameKey(String((d.data() as any).sku)) !== sameKey(l.sku)) continue;
          const ok = await db().runTransaction(async (tx) => {
            const p = (await tx.get(d.ref)).data() as any;
            if (p?.status !== "ready") return false;
            const cref = p.clearanceItemId ? db().collection("clearanceItems").doc(p.clearanceItemId) : null;
            const c = cref ? ((await tx.get(cref)).data() as any) : null;
            if (c && !clearanceFree(c)) return false; // sold there, or someone is paying for it now
            // Meesho took the 1 off its own count when it sold, so nothing is left to correct there.
            tx.update(d.ref, { status: "sold_meesho", onMeesho: false, soldAwb: awb, soldOrderNo: l.orderNo, soldAt: Date.now() });
            if (cref && c && c.status !== "removed") tx.update(cref, { status: "removed", removedAt: Date.now(), removedReason: "sold on Meesho" });
            return true;
          });
          taken.add(d.id);
          if (!ok) continue;
          used.push(d.id);
          use.push({ awb, orderNo: l.orderNo, sku: l.sku, piece: d.id, image: String((d.data() as any).image || "") });
          break;
        }
      }
      if (l.qty > used.length - had) cut.push({ sku: l.sku, qty: l.qty - (used.length - had) });
    }
    if (used.length) await ref.update({ readyPieces: used });
  }
  // The labels are saved either way: a stock miscount must not make the admin upload them again.
  let stock: Awaited<ReturnType<typeof drawStock>> | null = null, stockError = "";
  if (cut.length && !recordOnly && !returnAwb && (await settings()).drawStock) {
    try { stock = await drawStock(cut); } catch (e: any) {
      console.error("[meesho] stock draw-down failed", e);
      stockError = "The labels are saved, but the website's stock was not lowered for them";
    }
  }
  // Insights only: the labels themselves are saved by now.
  await ordersFromLabels(labels, sales, rets).catch((e) => console.error("[meesho] order history", e?.message || e));
  return { added, already, use, stock, stockError };
}

async function lookup(data: any) {
  const awb = cleanAwb(data?.code);
  const order = cleanOrder(data?.code);
  if (awb.length < 5) throw new HttpsError("invalid-argument", "Scan or type the AWB or order number");
  let snap: any = await db().collection("meeshoShipments").doc(awb).get();
  if (!snap.exists) {
    const q = await db().collection("meeshoShipments").where("orderNos", "array-contains-any", [...new Set([order, `${order}_1`])]).limit(1).get();
    snap = q.docs[0];
  }
  if (!snap?.exists) return { found: false, code: awb };
  const s = snap.data() as any;
  const ret = (await db().collection("meeshoReturns").doc(returnKey(s.awb, s.orderNos)).get()).data() as any;
  return {
    found: true, code: s.awb, orderNos: s.orderNos || [], returned: ret ? { at: ret.at, how: ret.how || "" } : null, ret: s.ret || null,
    lines: await Promise.all((s.lines as any[]).map(async (l) => ({ ...l, ...(await describe(l.sku)) }))),
  };
}
/** The parcel, not the AWB: a customer return carries a new AWB for the same order. */
const returnKey = (awb: string, orderNos?: string[]) => (orderNos?.length ? [...orderNos].sort()[0] : awb) || awb;

async function saveReturn(data: any, uid: string) {
  const awb = cleanAwb(data?.awb);
  const orderNos: string[] = (Array.isArray(data?.orderNos) ? data.orderNos : []).map(cleanOrder).filter(Boolean);
  const lines: any[] = (Array.isArray(data?.lines) ? data.lines : []).slice(0, 20);
  if (!lines.length) throw new HttpsError("invalid-argument", "Nothing to save");
  // A parcel entered by hand with no AWB or order number can't be told from the next one.
  const key = awb || orderNos.length ? returnKey(awb, orderNos) : db().collection("meeshoReturns").doc().id;

  type Out = { piece: any; clearance: any | null };
  const out: Out[] = [];
  for (const l of lines) {
    const sku = cleanSku(l?.sku);
    const qty = Math.max(1, Math.min(50, Math.floor(Number(l?.qty) || 1)));
    if (!sku) throw new HttpsError("invalid-argument", "A line has no SKU");
    const good = l?.condition === "good";
    const d: any = await describe(sku, String(l?.modelId || "") || undefined);
    const onClearance = good && l?.clearance === true;
    const price = Math.round(Number(l?.price) || 0);
    if (onClearance) {
      if (!d.brand || !d.model) throw new HttpsError("failed-precondition", `${sku}: choose the phone model for Clearance`);
      if (!d.listing) throw new HttpsError("failed-precondition", `${sku}: ${d.design} has no phone skin listing on the website, so it can't go on Clearance`);
      if (!(price > 0)) throw new HttpsError("invalid-argument", `${sku}: set a Clearance price`);
    }
    if (good && !onClearance && l?.meesho === false) throw new HttpsError("invalid-argument", `${sku}: choose Meesho, Clearance or both`);
    for (let n = 0; n < qty; n++) {
      out.push({
        piece: {
          sku, design: d.design || "", name: d.name || "", finish: d.finish || "", brand: d.brand || "", model: d.model || "",
          image: d.image || "", productId: d.listing?.productId || "", awb, orderNo: orderNos[0] || "",
          status: good ? "ready" : "damaged", meesho: good && l?.meesho !== false, onMeesho: false,
          scannedAt: Date.now(), scannedBy: uid,
        },
        clearance: onClearance ? {
          status: "available", productId: d.listing.productId, productTitle: d.listing.title, productSlug: d.listing.slug,
          productImage: d.image, variant: d.listing.variant, sku: d.design, phoneBrand: d.brand, phoneModel: d.model,
          price, originalPrice: d.listing.price, source: "meesho_return",
          // Clearance is sold by direct UPI (owner's call, 18 Oct 2026), RTO skins included.
          personal: true, createdAt: Date.now(), createdBy: uid,
        } : null,
      });
    }
  }
  if (out.length > 100) throw new HttpsError("invalid-argument", "Too many pieces in one parcel");

  const batch = db().batch();
  // create() refuses a second scan of the same parcel, even from two phones at once.
  batch.create(db().collection("meeshoReturns").doc(key), {
    awb, orderNos, pieces: out.length, good: out.filter((o) => o.piece.status === "ready").length,
    damaged: out.filter((o) => o.piece.status === "damaged").length, at: Date.now(), by: uid,
  });
  for (const o of out) {
    const pref = db().collection("meeshoPieces").doc();
    if (o.clearance) {
      const cref = db().collection("clearanceItems").doc();
      batch.set(cref, { ...o.clearance, meeshoPieceId: pref.id });
      o.piece.clearanceItemId = cref.id;
    }
    batch.set(pref, { ...o.piece, returnKey: key });
  }
  try { await batch.commit(); } catch (e: any) {
    if (e?.code === 6) throw new HttpsError("already-exists", "This parcel was already scanned as a return");
    throw e;
  }
  return { ok: true, good: out.filter((o) => o.piece.status === "ready").length, damaged: out.filter((o) => o.piece.status === "damaged").length, clearance: out.filter((o) => o.clearance).length };
}

/** Every piece that matters now, with its Clearance state joined in, and what Meesho's count still needs. */
async function readPieces() {
  const [live, recent] = await Promise.all([
    // Ready ones, and any the last uploaded sheet still counts on Meesho.
    Promise.all([
      db().collection("meeshoPieces").where("status", "==", "ready").get(),
      db().collection("meeshoPieces").where("onMeesho", "==", true).get(),
    ]),
    db().collection("meeshoPieces").orderBy("scannedAt", "desc").limit(200).get(),
  ]);
  return joinPieces([...live[0].docs, ...live[1].docs, ...recent.docs]);
}

/** How many came back in all, and what became of them: the page itself holds only the latest. */
async function pieceTotals() {
  const col = db().collection("meeshoPieces");
  const n = async (q: admin.firestore.Query) => (await q.count().get()).data().count;
  const [all, sold_meesho, damaged, removed] = await Promise.all([n(col), ...["sold_meesho", "damaged", "removed"].map((s) => n(col.where("status", "==", s)))]);
  return { all, sold_meesho, damaged, removed };
}

async function joinPieces(all: admin.firestore.QueryDocumentSnapshot[]) {
  const docs = new Map<string, any>();
  for (const d of all) docs.set(d.id, d.data());
  const cids = [...docs.values()].map((p) => p.clearanceItemId).filter(Boolean);
  const cs = new Map<string, any>();
  for (let i = 0; i < cids.length; i += 300) {
    (await db().getAll(...cids.slice(i, i + 300).map((id: string) => db().collection("clearanceItems").doc(id)))).forEach((d) => cs.set(d.id, d.data()));
  }
  return [...docs.entries()].map(([id, p]) => {
    const c = p.clearanceItemId ? cs.get(p.clearanceItemId) : null;
    const soldHere = p.status === "ready" && c?.status === "sold";
    const status = soldHere ? "sold_clearance" : p.status;
    const want = status === "ready" && p.meesho !== false;
    return {
      id, sku: p.sku, design: p.design, name: p.name, finish: p.finish, brand: p.brand, model: p.model, image: p.image,
      awb: p.awb, orderNo: p.orderNo, scannedAt: p.scannedAt, status, meesho: p.meesho !== false, onMeesho: p.onMeesho === true,
      clearance: c ? { status: c.status, price: c.price, held: c.status === "reserved" && !isBuyable(c) } : null,
      soldAwb: p.soldAwb || "", want, delta: (want ? 1 : 0) - (p.onMeesho === true ? 1 : 0),
    };
  }).sort((a, b) => Number(b.scannedAt) - Number(a.scannedAt));
}

/** Every piece scanned in a period (a day, from the page). */
async function returnsBetween(data: any) {
  const from = Number(data?.from), to = Number(data?.to);
  if (!(from > 0) || !(to > from) || to - from > 32 * 86400_000) throw new HttpsError("invalid-argument", "Choose a day, or up to a month");
  const s = await db().collection("meeshoPieces").where("scannedAt", ">=", from).where("scannedAt", "<", to).limit(2000).get();
  return { pieces: await joinPieces(s.docs) };
}

/**
 * The packing list for a day's labels: for each parcel, what to take from the
 * returned pieces and what to cut new. Kept on the server so the packer's
 * phone shows the list that was uploaded on the computer.
 */
async function packingList(data: any) {
  const from = Number(data?.from), to = Number(data?.to);
  if (!(from > 0) || !(to > from) || to - from > 2 * 86400_000) throw new HttpsError("invalid-argument", "Choose a day");
  const ships = (await db().collection("meeshoShipments").where("createdAt", ">=", from).where("createdAt", "<", to).limit(1000).get())
    .docs.map((d) => d.data() as any).filter((x) => !x.old && !x.returnAwb);
  return packed(ships.sort((a, b) => a.createdAt - b.createdAt || String(a.page).localeCompare(String(b.page), "en", { numeric: true })));
}

/** What was packed in the last 30 days, newest first. */
async function packLog() {
  const s = await db().collection("meeshoShipments").where("packedAt", ">", Date.now() - 30 * 86400_000).orderBy("packedAt", "desc").limit(3000).get();
  return packed(s.docs.map((d) => d.data() as any));
}

/** The packer is done with these parcels: they leave the packing list for the log. Undo puts them back. */
async function markPacked(data: any, uid: string) {
  const awbs = [...new Set<string>((Array.isArray(data?.awbs) ? data.awbs : []).map(cleanAwb))].filter((a) => a.length >= 8).slice(0, 400);
  if (!awbs.length) throw new HttpsError("invalid-argument", "Nothing to mark");
  const del = admin.firestore.FieldValue.delete(), packedAt = Date.now();
  const batch = db().batch();
  for (const a of awbs) batch.update(db().collection("meeshoShipments").doc(a), data?.undo === true ? { packedAt: del, packedBy: del } : { packedAt, packedBy: uid });
  await batch.commit();
  return { ok: true, packedAt };
}

/**
 * Packed from a fresh sheet, not the returned piece the list asked for (owner,
 * 22 Dec 2026): parcels get packed through the day, and the returned piece is
 * only noticed later. The piece goes back to ready (Clearance again if this
 * sale had taken it off there, and the next Meesho sheet counts it), the sheet
 * actually cut comes off the website's stock, and the parcel is marked packed.
 */
async function packedFresh(data: any, uid: string) {
  const awb = cleanAwb(data?.awb);
  const ref = db().collection("meeshoShipments").doc(awb);
  const ship = (await ref.get()).data() as any;
  if (!ship) throw new HttpsError("not-found", "No such parcel");
  const ids: string[] = ship.readyPieces || [];
  if (!ids.length) throw new HttpsError("failed-precondition", "This parcel has no returned piece to leave");
  const freed: string[] = [], cut: Array<{ sku: string; qty: number }> = [];
  for (const id of ids) {
    const pref = db().collection("meeshoPieces").doc(id);
    const sku = await db().runTransaction(async (tx) => {
      const p = (await tx.get(pref)).data() as any;
      if (!p || p.status !== "sold_meesho" || p.soldAwb !== awb) return null;
      const cref = p.clearanceItemId ? db().collection("clearanceItems").doc(p.clearanceItemId) : null;
      const c = cref ? ((await tx.get(cref)).data() as any) : null;
      const del = admin.firestore.FieldValue.delete();
      tx.update(pref, { status: "ready", onMeesho: false, soldAwb: del, soldOrderNo: del, soldAt: del, freedFrom: awb, freedAt: Date.now() });
      if (cref && c?.status === "removed" && c.removedReason === "sold on Meesho") tx.update(cref, { status: "available", removedAt: del, removedReason: del });
      return String(p.sku || "");
    });
    if (sku === null) continue;
    freed.push(id);
    const c = cut.find((x) => sameKey(x.sku) === sameKey(sku));
    if (c) c.qty++; else cut.push({ sku, qty: 1 });
  }
  const packedAt = Date.now();
  await ref.update({
    readyPieces: ids.filter((id) => !freed.includes(id)), ...(freed.length ? { freshInstead: admin.firestore.FieldValue.arrayUnion(...freed) } : {}),
    packedAt, packedBy: uid, updatedAt: packedAt,
  });
  let stockError = "";
  if (cut.length && (await settings()).drawStock) {
    try { await drawStock(cut); } catch (e: any) { console.error("[meesho] fresh cut draw-down", e); stockError = "Packed, but the website's stock was not lowered for the sheet cut"; }
  }
  return { ok: true, packedAt, freed: freed.length, stockError };
}

/*
 * A goskinly.com order that a returned piece can fill (owner, 22 Dec 2026):
 * the order page shows it, so the packer takes it out of returns instead of
 * cutting a new one. Only Meesho returns (meeshoPieces, ready): website
 * orders are prepaid and don't come back (owner). Matched on design code +
 * phone brand and model.
 */
const designOf = (sku: unknown) => (String(sku || "").toUpperCase().match(/^[A-Z]{1,2}-\d+/) || [""])[0];
const phoneKey = (brand: unknown, model: unknown) => { const b = norm(brand), m = norm(model); return b + (m.startsWith(b) ? m.slice(b.length) : m); };

async function returnsForOrder(data: any) {
  const orderId = String(data?.orderId || "");
  const o = orderId ? ((await db().collection("orders").doc(orderId).get()).data() as any) : null;
  if (!o) throw new HttpsError("not-found", "No such order");
  const items: any[] = Array.isArray(o.items) ? o.items : [];
  const want = items.map((it) => ({ design: designOf(it.sku), phone: it.phoneModel ? phoneKey(it.phoneBrand, it.phoneModel) : "" }));
  const used: any[] = Array.isArray(o.returnPiecesUsed) ? o.returnPiecesUsed : [];
  if (!want.some((w) => w.design && w.phone)) return { lines: [], used };
  const pieces = await db().collection("meeshoPieces").where("status", "==", "ready").get();
  const cids = pieces.docs.map((d) => (d.data() as any).clearanceItemId).filter(Boolean);
  const cs = new Map<string, any>();
  for (let i = 0; i < cids.length; i += 300) (await db().getAll(...cids.slice(i, i + 300).map((id: string) => db().collection("clearanceItems").doc(id)))).forEach((d) => cs.set(d.id, d.data()));
  const all = pieces.docs.filter((d) => clearanceFree(cs.get((d.data() as any).clearanceItemId))).map((d) => { const p = d.data() as any; return {
    kind: "meesho", id: d.id, design: String(p.design || designOf(p.sku)), phone: phoneKey(p.brand, p.model), brand: p.brand || "", model: p.model || "",
    name: p.name || "", image: p.image || "", at: Number(p.scannedAt) || 0, from: "Meesho return", ref: p.awb || p.orderNo || "" }; });
  return {
    used,
    lines: want.map((w, i) => ({ index: i, pieces: w.design && w.phone ? all.filter((p) => p.design === w.design && p.phone === w.phone).slice(0, 5) : [] })).filter((l) => l.pieces.length),
  };
}

/**
 * The packer took the returned piece for this order line. The piece is sold
 * (and comes off Clearance, and off Meesho with the next sheet), and the sheet
 * the order took from stock when it was confirmed is given back, since nothing
 * was cut for it.
 */
async function useForOrder(data: any, uid: string) {
  const orderId = String(data?.orderId || ""), index = Math.floor(Number(data?.index)), kind = "meesho", id = String(data?.id || "-");
  const oref = db().collection("orders").doc(orderId || "-");
  const o = (await oref.get()).data() as any;
  if (!o) throw new HttpsError("not-found", "No such order");
  const it = (o.items || [])[index];
  if (!it) throw new HttpsError("invalid-argument", "No such line");
  if (!o.materialConsumed || o.materialReleasedAt) throw new HttpsError("failed-precondition", "This order has not taken stock (not confirmed yet, or cancelled)");
  if ((o.returnPiecesUsed || []).filter((u: any) => u.index === index).length >= (Number(it.quantity) || 1)) throw new HttpsError("failed-precondition", "This line already has its returned pieces");
  const now = Date.now(), tag = { soldOrderId: orderId, soldOrderNo: o.orderNumber || "", soldAt: now, soldBy: uid };
  await db().runTransaction(async (tx) => {
    const pref = db().collection("meeshoPieces").doc(id);
    const p = (await tx.get(pref)).data() as any;
    if (p?.status !== "ready") throw new HttpsError("failed-precondition", "That piece is no longer in returns");
    const cref = p.clearanceItemId ? db().collection("clearanceItems").doc(p.clearanceItemId) : null;
    const c = cref ? ((await tx.get(cref)).data() as any) : null;
    if (c && !clearanceFree(c)) throw new HttpsError("failed-precondition", "Someone is buying that piece on Clearance right now");
    tx.update(pref, { status: "sold_site", ...tag });
    if (cref && c && c.status !== "removed") tx.update(cref, { status: "removed", removedAt: now, removedReason: "used for a website order" });
    tx.update(oref, { returnPiecesUsed: admin.firestore.FieldValue.arrayUnion({ index, kind, id, at: now }) });
  });
  // One piece's worth of the sheet or roll this line took goes back on the shelf.
  let stockError = "";
  try {
    const { wanted } = await materialDemand(db(), [{ productId: it.productId, variant: it.variant, quantity: 1 }]);
    for (const e of wanted.values()) {
      const field = e.unit === "sheets" ? "sheetsAvailable" : "metersAvailable", ref = db().collection(e.collection).doc(e.docId);
      await db().runTransaction(async (tx) => {
        const before = Number(((await tx.get(ref)).data() as any)?.[field]) || 0;
        tx.update(ref, { [field]: Number((before + e.amount).toFixed(4)), updatedAt: Date.now(), _move: { id: `return-piece-${orderId}-${index}-${now}`, reason: "return_piece", orderId, synced: true } });
      });
    }
    // What the order took is now less by this much, so cancelling it later doesn't give the sheet back twice.
    await db().runTransaction(async (tx) => {
      const cur = (await tx.get(oref)).data() as any;
      const rows: any[] = Array.isArray(cur?.materialConsumed) ? cur.materialConsumed.map((r: any) => ({ ...r })) : [];
      for (const e of wanted.values()) {
        const r = rows.find((x) => String(x.code).toUpperCase() === e.code.toUpperCase() && Number(x.before) > Number(x.after));
        if (r) r.after = Number(Math.min(Number(r.before), Number(r.after) + e.amount).toFixed(4));
      }
      tx.update(oref, { materialConsumed: rows });
    });
    await syncStockForDesign(db(), [...wanted.values()].map((e) => e.code));
  } catch (e: any) { console.error("[meesho] return piece stock", e); stockError = "Piece marked, but the sheet was not put back in stock"; }
  return { ok: true, stockError };
}

async function packed(ships: any[]) {
  const ids = [...new Set<string>(ships.flatMap((x) => x.readyPieces || []))];
  const pieces = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 300) {
    (await db().getAll(...ids.slice(i, i + 300).map((id) => db().collection("meeshoPieces").doc(id)))).forEach((d) => { if (d.exists) pieces.set(d.id, d.data()); });
  }
  return {
    parcels: ships.map((x) => {
      const left = (x.readyPieces || []).map((id: string) => pieces.get(id)).filter(Boolean);
      return {
        awb: x.awb, page: x.page || "", packedAt: Number(x.packedAt) || 0, freshInstead: (x.freshInstead || []).length,
        lines: (x.lines || []).map((l: any) => {
          const mine: any[] = [];
          for (let n = 0; n < (Number(l.qty) || 1); n++) {
            const i = left.findIndex((p: any) => sameKey(p.sku) === sameKey(l.sku));
            if (i < 0) break;
            mine.push(left.splice(i, 1)[0]);
          }
          return {
            sku: l.sku, qty: Number(l.qty) || 1, orderNo: l.orderNo || "", design: parseSku(l.sku)?.design || "",
            returned: mine.map((p) => ({ name: p.name || "", brand: p.brand || "", model: p.model || "", image: p.image || "", awb: p.awb || "", scannedAt: p.scannedAt })),
          };
        }),
      };
    }),
  };
}

/**
 * Meesho sales since a moment, from the labels uploaded after it: the page
 * keeps one inventory file and works out today's count from these, so a fresh
 * file isn't needed every day.
 */
async function salesSince(data: any) {
  const since = Math.max(Number(data?.since) || 0, Date.now() - 45 * 86400_000);
  const s = await db().collection("meeshoShipments").where("createdAt", ">", since).limit(5000).get();
  const sales: Array<{ sku: string; qty: number; at: number }> = [];
  s.docs.forEach((d) => { const x = d.data() as any; if (!x.returnAwb && !x.old) for (const l of x.lines || []) sales.push({ sku: l.sku, qty: Number(l.qty) || 1, at: Number(x.createdAt) }); });
  return { sales };
}

/** Designs the website has none left of: the stock sheet offers to zero them on Meesho. */
async function emptyDesigns() {
  const [cut, roll] = await Promise.all([
    db().collection("cutoutInventory").where("sheetsAvailable", "<=", 0).get(),
    db().collection("rollInventory").where("metersAvailable", "<=", ROLL_EMPTY_M).get(),
  ]);
  return [...cut.docs.map((d) => String((d.data() as any).cutoutNumber || "")), ...roll.docs.map((d) => String((d.data() as any).rNumber || ""))]
    .map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{1,2}-\d+$/.test(c)).sort();
}

/** The last sheet is on Meesho: these pieces are (or are no longer) in its count. */
async function sheetUploaded(data: any) {
  const rows: any[] = (Array.isArray(data?.pieces) ? data.pieces : []).slice(0, 450);
  const batch = db().batch();
  let n = 0;
  for (const r of rows) {
    const id = String(r?.id || "");
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) continue;
    batch.update(db().collection("meeshoPieces").doc(id), { onMeesho: r?.onMeesho === true, sheetAt: Date.now() });
    n++;
  }
  if (n) await batch.commit();
  return { ok: true, pieces: n };
}

/**
 * Meesho's inventory file, shared by every browser the admin uses. It was kept
 * only in the browser it was chosen in, so another one could make no sheet and
 * finished designs stayed on sale (L-321, 19 Dec 2026).
 *   known    { sku: { stock, at } }: counts set by the sheets uploaded since the file
 *   pending  the sheet downloaded last, until "I uploaded it"
 */
const PART = 900_000;
const stockCol = () => db().collection("meeshoStock");
const pack = (v: unknown) => gzipSync(Buffer.from(JSON.stringify(v)));
const unpack = (b: any) => (b ? JSON.parse(gunzipSync(Buffer.from(b)).toString()) : null);

async function stockState(data: any) {
  const s = (await stockCol().doc("state").get()).data() as any;
  if (!s?.id) return { file: null };
  const out = { file: { id: s.id, name: s.name, at: s.at }, known: unpack(s.known) || {}, pending: unpack(s.pending) };
  if (String(data?.have || "") === s.id) return out;
  const parts = await db().getAll(...Array.from({ length: s.parts }, (_, i) => stockCol().doc(`f${i}`)));
  // A part written by a newer file while this was read: the page asks again.
  if (parts.some((p) => p.data()?.id !== s.id)) throw new HttpsError("aborted", "The inventory file was just changed. Refresh the page.");
  return { ...out, data: Buffer.concat(parts.map((p) => Buffer.from(p.data()!.b))).toString("base64") };
}

async function saveStockFile(data: any, uid: string) {
  const buf = Buffer.from(String(data?.data || ""), "base64");
  if (buf.length < 1000 || buf.length > 7_000_000 || buf.subarray(0, 2).toString() !== "PK") throw new HttpsError("invalid-argument", "This is not an .xlsx file");
  const at = Math.min(Date.now(), Number(data?.at) || Date.now());
  const before = (await stockCol().doc("state").get()).data() as any;
  // A browser handing over the copy it already had never replaces a newer file.
  if (data?.handover === true && before?.id && Number(before.at) >= at) return { id: "", kept: true };
  const id = stockCol().doc().id, parts = Math.ceil(buf.length / PART);
  for (let i = 0; i < parts; i++) await stockCol().doc(`f${i}`).set({ id, b: buf.subarray(i * PART, (i + 1) * PART) });
  await stockCol().doc("state").set({
    id, parts, at, name: String(data?.name || "Inventory.xlsx").slice(0, 120), updatedAt: Date.now(), by: uid,
    known: pack(data?.known || {}), pending: data?.pending ? pack(data.pending) : null,
  });
  return { id };
}

/** A sheet was downloaded (`pending`), thrown away (null), or is on Meesho now (`done`). */
async function saveStockSheet(data: any) {
  const ref = stockCol().doc("state");
  return db().runTransaction(async (tx) => {
    const s = (await tx.get(ref)).data() as any;
    if (!s?.id || s.id !== String(data?.id || "")) throw new HttpsError("failed-precondition", "The inventory file was changed in another browser. Refresh the page.");
    if (data?.done !== true) { tx.update(ref, { pending: data?.pending ? pack(data.pending) : null, updatedAt: Date.now() }); return { ok: true }; }
    const p = unpack(s.pending), known = unpack(s.known) || {};
    if (!p || p.at !== Number(data?.at)) throw new HttpsError("failed-precondition", "That sheet was already marked, or a newer one was made. Refresh the page.");
    for (const [sku, stock] of Object.entries(p.known || {})) known[sku] = { stock, at: p.at };
    tx.update(ref, { known: pack(known), pending: null, updatedAt: Date.now() });
    return { ok: true, known };
  });
}

/**
 * Every order since the start, from Meesho's own orders files (Insights).
 * Labels only go back to the day they were first uploaded here, and say
 * nothing of what happened next; these do. One gzipped document, by sub order
 * number, so a newer file just brings the statuses up to date.
 *   orders { "3590…_1": [sku, "2026-12-01", "DELIVERED", qty, amount] }, looks { sku: Look }
 */
const ordersRef = () => stockCol().doc("orders");
type Order = [sku: string, on: string, status: string, qty: number, amount: number];
async function saveOrders(data: any) {
  const add = new Map<string, Order>();
  for (const r of (Array.isArray(data?.orders) ? data.orders : []).slice(0, 10_000)) {
    const no = cleanOrder(r?.orderNo), sku = cleanSku(r?.sku), on = String(r?.on || "");
    if (no.length < 8 || !sku || !/^20\d{2}-\d{2}-\d{2}$/.test(on)) continue;
    add.set(no, [sku, on, String(r?.status || "").toUpperCase().replace(/[^A-Z_]/g, "").slice(0, 30), Math.max(1, Math.min(50, Math.floor(Number(r?.qty) || 1))), Math.max(0, Math.min(1e6, Number(r?.amount) || 0))]);
  }
  if (!add.size) throw new HttpsError("invalid-argument", "No orders were found in that file");
  const added = await mergeOrders((cur) => {
    let n = 0;
    for (const [no, o] of add) {
      if (!cur[no]) n++;
      // Meesho's orders file still says DELIVERED for what the returns list says the buyer sent back.
      cur[no] = cur[no]?.[2] === "CUSTOMER_RETURN" ? [o[0], o[1], "CUSTOMER_RETURN", o[3], o[4]] : o;
    }
    return n;
  });
  return { added, updated: add.size - added };
}

/** Changes the kept orders in one go; nothing is written when `change` returns 0 and `always` is off. */
async function mergeOrders(change: (cur: Record<string, Order>) => number, always = true): Promise<number> {
  return db().runTransaction(async (tx) => {
    const cur: Record<string, Order> = unpack(((await tx.get(ordersRef())).data() as any)?.orders) || {};
    const n = change(cur);
    if (!n && !always) return 0;
    const orders = pack(cur);
    if (orders.length > 900_000) throw new HttpsError("resource-exhausted", "There are too many orders to keep in one place now. Tell the developer.");
    tx.set(ordersRef(), { orders, count: Object.keys(cur).length, updatedAt: Date.now() }, { merge: true });
    return n;
  });
}

/** The day's labels and the returns list feed the history too, so the orders file is needed only for what came before them. */
async function ordersFromLabels(labels: Map<string, Array<{ sku: string; qty: number; orderNo: string }>>, sales: Map<string, any>, rets: Map<string, any>) {
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  await mergeOrders((cur) => {
    let n = 0;
    for (const [awb, lines] of labels) {
      const ret = rets.get(awb), sale = sales.get(awb);
      lines.forEach((l, i) => {
        if (!l.orderNo) return;
        const had = cur[l.orderNo];
        if (ret) {
          const status = ret.type === "customer" ? "CUSTOMER_RETURN" : ret.type === "rto" ? (ret.state === "delivered" ? "RTO_COMPLETE" : "RTO_LOCKED") : "";
          if (had && status && had[2] !== status) { cur[l.orderNo] = [had[0], had[1], status, had[3], had[4]]; n++; }
        } else if (!had) {
          // A label is one amount, whatever the number of products on it.
          cur[l.orderNo] = [l.sku, sale?.on || today, "LABEL", l.qty, i ? 0 : sale?.amount || 0]; n++;
        }
      });
    }
    return n;
  }, false);
}

/** The orders, and what their SKUs are. Some SKUs are left for the next call (`more`) when there are many new ones. */
async function readOrders() {
  const d = (await ordersRef().get()).data() as any;
  const orders: Record<string, Order> = unpack(d?.orders) || {}, looks: Record<string, any> = unpack(d?.looks) || {};
  const fresh = [...new Set(Object.values(orders).map((o) => o[0]))].filter((sku) => !looks[sku]);
  const now = fresh.slice(0, 150);
  for (let i = 0; i < now.length; i += 12) {
    await Promise.all(now.slice(i, i + 12).map(async (sku) => {
      const l = await lookAt(sku).catch(() => null);
      if (l) looks[sku] = { ...l, candidates: [] };
    }));
  }
  if (now.length) await ordersRef().set({ looks: pack(looks) }, { merge: true });
  return { orders: Object.entries(orders), looks, at: Number(d?.updatedAt) || 0, more: fresh.length > now.length };
}

/** Take a piece out (lost, damaged, sold elsewhere), from Clearance too. */
async function removePiece(data: any) {
  const ref = db().collection("meeshoPieces").doc(String(data?.id || "-"));
  await db().runTransaction(async (tx) => {
    const p = (await tx.get(ref)).data() as any;
    if (!p) throw new HttpsError("not-found", "No such piece");
    if (p.status !== "ready") throw new HttpsError("failed-precondition", "That piece is no longer ready");
    const cref = p.clearanceItemId ? db().collection("clearanceItems").doc(p.clearanceItemId) : null;
    const c = cref ? ((await tx.get(cref)).data() as any) : null;
    if (c && !clearanceFree(c)) throw new HttpsError("failed-precondition", "A Clearance order has this piece");
    tx.update(ref, { status: "removed", removedAt: Date.now() });
    if (cref && c && c.status !== "removed") tx.update(cref, { status: "removed", removedAt: Date.now() });
  });
  return { ok: true };
}

/** Finished designs: 0 on the website too. stockHistory.ts sees the change and recounts every listing made from them. */
async function zeroWebsite(data: any) {
  const codes = [...new Set<string>((Array.isArray(data?.codes) ? data.codes : []).map((c: any) => String(c).trim().toUpperCase()))].filter((c) => /^[A-Z]{1,2}-\d+$/.test(c)).slice(0, 60);
  if (!codes.length) throw new HttpsError("invalid-argument", "No design codes given");
  const done: string[] = [], missing: string[] = [];
  for (const code of codes) {
    const c = (await db().collection("cutoutInventory").where("cutoutNumber", "==", code).limit(1).get()).docs[0];
    const r = c ? null : (await db().collection("rollInventory").where("rNumber", "==", code).limit(1).get()).docs[0];
    const d = c || r;
    if (!d) { missing.push(code); continue; }
    await d.ref.update({ [c ? "sheetsAvailable" : "metersAvailable"]: 0, updatedAt: Date.now() });
    done.push(code);
  }
  return { done, missing };
}

// 1 GB for its faster processor, not the memory: at 256 MB a cold start took 7 seconds (15 Dec 2026).
export const meeshoDesk = functionsV1.runWith({ memory: "1GB", timeoutSeconds: 120 }).https.onCall(async (data: any, context: any) => {
  const { uid } = await requireAdmin(context);
  // The open page asks this every few minutes, so the next scan doesn't wait for a cold start.
  if (data?.action === "warm") return { ok: true };
  await loadLinks();
  switch (String(data?.action || "")) {
    case "state": {
      const [pieces, set, totals] = await Promise.all([readPieces(), settings(), pieceTotals()]);
      // ~130 KB: sent only when the page doesn't have this version.
      return { pieces, totals, settings: set, linksAt, ...(Number(data?.linksAt) === linksAt ? {} : { links: Object.fromEntries(links) }) };
    }
    case "saveLinks": return saveLinks(data);
    case "importLabels": return importLabels(data, uid);
    case "lookup": return lookup(data);
    case "describe": return describe(cleanSku(data?.sku), String(data?.modelId || "") || undefined);
    case "saveReturn": return saveReturn(data, uid);
    case "returns": return returnsBetween(data);
    case "gone": return markGone(data, uid);
    case "index": return scanIndex(data);
    case "expected": return expectedReturns();
    case "packing": return packingList(data);
    case "packed": return markPacked(data, uid);
    case "packedFresh": return packedFresh(data, uid);
    case "returnsForOrder": return returnsForOrder(data);
    case "useForOrder": return useForOrder(data, uid);
    case "packLog": return packLog();
    case "sheetData": { const [codes, sold] = await Promise.all([emptyDesigns(), salesSince(data)]); return { codes, ...sold }; }
    case "sheetUploaded": return sheetUploaded(data);
    case "stockState": return stockState(data);
    case "saveStockFile": return saveStockFile(data, uid);
    case "saveStockSheet": return saveStockSheet(data);
    case "saveOrders": return saveOrders(data);
    case "orders": return readOrders();
    case "removePiece": return removePiece(data);
    case "zeroWebsite": return zeroWebsite(data);
    case "saveSettings": {
      const priceMatte = Math.round(Number(data?.priceMatte)), price3d = Math.round(Number(data?.price3d));
      if (!(priceMatte > 0) || !(price3d > 0)) throw new HttpsError("invalid-argument", "Both prices must be more than 0");
      await db().doc("settings/meesho").set({ clearanceOn: data?.clearanceOn !== false, drawStock: data?.drawStock !== false, priceMatte, price3d, keepEach: Math.min(5, Math.max(1, Math.round(Number(data?.keepEach) || DEFAULTS.keepEach))), updatedAt: Date.now() }, { merge: true });
      return settings();
    }
    default: throw new HttpsError("invalid-argument", "Unknown action");
  }
});
