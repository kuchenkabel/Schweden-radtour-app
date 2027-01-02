/** Von Hand geprüfte offizielle Lagerplätze und Schutzgebiete, in denen nur dort übernachtet werden darf. */
import { haversineKm } from "./geo";
import type { Cat, Poi, PoiIndex } from "./pois";
import { FEGEN_FEE, FEGEN_TICKET, LAGERPLAETZE } from "./content/lagerplaetze";
import PRUEFUNG from "../data/lagerplaetze-pruefung.json";

const SAME = new Set<Cat>(["lager", "vindskydd", "camping"]);

/**
 * Trägt die geprüften Lagerplätze ein: vorhandene OSM-Einträge (≤ 250 m) werden ergänzt und behalten ihre id,
 * fehlende kommen hinzu. Erst nach `loadCamp` aufrufen, damit sich keine id verschiebt.
 */
export function applyLagerplaetze(index: PoiIndex): void {
  for (const l of LAGERPLAETZE) {
    const x: Record<string, string> = {
      off: "1", tent: "yes", fee: FEGEN_FEE, book: FEGEN_TICKET, web: l.web,
      ...(l.hut ? { hut: "1" } : {}), ...(l.boat ? { boat: "1" } : {}), ...(l.desc ? { desc: l.desc } : {}),
    };
    const hits = index.nearest([l.lon, l.lat], SAME, 0.25, 5).map((r) => r.poi);
    // Ein zweiter Eintrag desselben Platzes würde doppelt in den Listen stehen
    for (const d of hits.slice(1)) index.hide(d);
    // Derselbe Name mit abweichender Lage (Götshult: OSM 0,9 km daneben): die Lage des Betreibers gilt
    const place = l.name.replace("Lägerplats ", "").toLowerCase();
    for (const { poi } of index.nearest([l.lon, l.lat], SAME, 1, 20))
      if (!hits.includes(poi) && poi.name.toLowerCase().includes(place)) index.hide(poi);
    if (hits[0]) Object.assign(hits[0], { cat: "lager", name: l.name, x: { ...hits[0].x, ...x } });
    else index.add([{ cat: "lager", lat: l.lat, lon: l.lon, name: l.name, x }]);
  }
}

interface Geprueft { name: string; kind: string; lat: number; lon: number; status: string; note?: string; fee?: string; cap?: string; src: string; neu?: number }

/** Kurzform des Prüfstatus in x.chk */
const CHK: Record<string, string> = { "bestätigt": "ok", zufahrt: "lim", "widersprüchlich": "w" };

/**
 * Online-Prüfung der Vindskydd und Lagerplätze zwischen Trelleborg und Göteborg (data/lagerplaetze-pruefung.json):
 * Status, Hinweis, Gebühr, Schlafplätze und Quelle an den passenden Eintrag (≤ 200 m) hängen, Plätze, die nur der
 * Anbieter kennt, ergänzen. Nach applyLagerplaetze aufrufen (Fegen bleibt bei der Betreiberliste).
 */
export function applyPruefung(index: PoiIndex, list: Geprueft[] = (PRUEFUNG as { plaetze: Geprueft[] }).plaetze): void {
  const cats = new Set<Cat>(["vindskydd", "lager"]);
  const add: Parameters<PoiIndex["add"]>[0] = [];
  for (const g of list) {
    const x: Record<string, string> = { chk: CHK[g.status] ?? "ok" };
    if (g.note) x.chknote = g.note;
    if (g.fee) x.chkfee = g.fee;
    if (g.cap) x.cap = g.cap;
    if (g.src.startsWith("http")) x.chksrc = g.src;
    if (g.status === "zufahrt") x.lim = "1";
    const near = index.nearest([g.lon, g.lat], cats, 0.2, 5);
    const hit = near.find((r) => r.poi.cat === g.kind) ?? near[0];
    if (hit) {
      if (hit.poi.x.off) continue;
      Object.assign(hit.poi.x, x);
    } else if (g.neu) {
      add.push({ cat: g.kind === "lager" ? "lager" : "vindskydd", lat: g.lat, lon: g.lon, name: g.name, x: { ...x, nk: "1", tent: g.kind === "lager" ? "yes" : "" } });
    }
  }
  if (add.length) index.add(add);
}

export interface PinRef { id: number; lat: number; lon: number; cat: Cat }

/**
 * ids sind nur Positionen im Datenpaket und verschieben sich mit jedem Update. Darum merkt sich der Plan zu jeder
 * Fixierung die Lage und sucht den Platz darüber wieder. Alte Pläne ohne Lage: die id gilt für die aktuellen Daten.
 */
export function resolvePins(pinned: number[], refs: PinRef[], index: PoiIndex): { pinned: number[]; refs: PinRef[] } {
  const out = new Map<number, PinRef>();
  for (const id of pinned) {
    const ref = refs.find((r) => r.id === id);
    let p: Poi | undefined = index.all[id];
    if (ref && !(p && haversineKm([ref.lon, ref.lat], [p.lon, p.lat]) < 0.03)) {
      const near = index.nearest([ref.lon, ref.lat], new Set<Cat>(["vindskydd", "lager", "camping", "stf", "hostel", "huette", "zeltplatz"]), 0.25, 20);
      p = (near.find((r) => r.poi.cat === ref.cat) ?? near.find((r) => r.poi.cat !== "zeltplatz"))?.poi;
    }
    if (p) out.set(p.id, { id: p.id, lat: p.lat, lon: p.lon, cat: p.cat });
  }
  return { pinned: [...out.keys()], refs: [...out.values()] };
}
