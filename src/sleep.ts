/**
 * Schlafplatz-Bewertung: Wassernähe (Badestelle/See) und Vorschläge für „heute Nacht“
 * nach Uhrzeit, bereits gefahrenen Kilometern und Ermüdung.
 */
import { CAT_INFO, isSleepSpot, tentInfo, type Poi, type PoiIndex } from "./pois";
import { indexAtKm, projectOnLine, type LonLat } from "./geo";
import type { StageSettings } from "./stages";

/** Bevorzugung je Schlafplatz-Typ (kleiner = besser). */
export const SLEEP_PENALTY: Partial<Record<string, number>> = {
  camping: 0, lager: 1, vindskydd: 2, stf: 3, huette: 4, hostel: 6, zeltplatz: 5,
};

/** Kategorien, bei denen Wasser nicht verlangt wird (Campingplatz hat Dusche/Wasser, Hütten/Hostels sind Unterkünfte). */
const NO_WATER_NEEDED = new Set(["camping", "stf", "hostel", "huette"]);

/** Abstand zum nächsten Wasser in m; null = unbekannt, Infinity = keins in der Nähe. Ergebnis wird zwischengespeichert. */
const waterCache = new Map<number, number | null>();
export function waterDistM(p: Poi, index: PoiIndex | null): number | null {
  if (p.cat === "zeltplatz") {
    const w = Number(p.x.wa);
    return Number.isFinite(w) ? (w >= 9999 ? Infinity : w) : null;
  }
  if (!index) return null;
  if (waterCache.has(p.id)) return waterCache.get(p.id)!;
  const near = index.nearest([p.lon, p.lat], new Set(["badplats"]), 0.6, 1)[0];
  const r = near ? near.km * 1000 : null;
  waterCache.set(p.id, r);
  return r;
}

/** Zuschlag (+) oder Bonus (−) für die Lage am Wasser. */
export function waterPenalty(p: Poi, index: PoiIndex | null): number {
  if (NO_WATER_NEEDED.has(p.cat)) return 0;
  const w = waterDistM(p, index);
  if (w === null) return 1; // unbekannt: leichter Malus gegenüber geprüft-am-Wasser
  if (w <= 150) return -1.5;
  if (w <= 400) return -0.5;
  return 3;
}

const RESERVE_PENALTY = 10;

/** Zuschlag/Bonus für Zeltplatz-Kandidaten nach Score (schöne, ruhige Stellen zuerst). */
export function qualityPenalty(p: Poi): number {
  // Campingplatz mit bestätigter Zelt-Erlaubnis bevorzugen
  if (tentInfo(p) === "unbekannt") return 1;
  if (p.cat !== "zeltplatz") return 0;
  const sc = Number(p.x.sc) || 60;
  // Im Schutzgebiet ist Zelten oft verboten: nicht von selbst vorschlagen, solange es etwas anderes gibt
  return (p.x.res ? RESERVE_PENALTY : 0) - Math.max(0, Math.min(2, (sc - 60) / 10));
}

/** Offene Stelle (Wiese, Gras, Heide) statt Wald? */
export const isOpenGround = (p: Poi) => p.cat === "zeltplatz" && /^(Wiese|offene)/.test(p.x.gr ?? "");

/** Nächster Vindskydd oder einfacher Zeltplatz im Umkreis von 1 km (m), sonst null. */
const shelterCache = new Map<number, number | null>();
export function shelterNear(p: Poi, index: PoiIndex | null): number | null {
  if (p.cat !== "zeltplatz" || !index) return null;
  let r = shelterCache.get(p.id);
  if (r === undefined) {
    const n = index.nearest([p.lon, p.lat], new Set(["vindskydd", "lager"]), 1, 1)[0];
    r = n ? n.km * 1000 : null;
    shelterCache.set(p.id, r);
  }
  return r;
}

/** Wunsch der Familie: Wildplätze auf Wiesen und in der Nähe eines Vindskydds. */
export function wildBonus(p: Poi, index: PoiIndex | null): number {
  const s = shelterNear(p, index);
  return (isOpenGround(p) ? -3 : 0) + (s === null ? 0 : s <= 500 ? -2 : -1);
}

/** „🌾 Wiese · ⛺ Vindskydd 300 m“ */
export function spotNote(p: Poi, index: PoiIndex | null): string {
  const s = shelterNear(p, index);
  return [isOpenGround(p) ? p.x.gr === "offene Heide" ? "🌾 Heide" : "🌾 Wiese" : "", s !== null ? `⛺ Schutzhütte/Zeltplatz in ${Math.max(50, Math.round(s / 50) * 50)} m` : ""].filter(Boolean).join(" · ");
}

/** Gesamtzuschlag für die Etappenplanung. */
export const sleepExtra = (index: PoiIndex | null) => (p: Poi) => waterPenalty(p, index) + qualityPenalty(p) + wildBonus(p, index);

export function waterLabel(p: Poi, index: PoiIndex | null): string {
  if (NO_WATER_NEEDED.has(p.cat)) return "";
  const w = waterDistM(p, index);
  if (w === null) return "Wasser unbekannt";
  if (w === Infinity) return "kein Wasser in der Nähe";
  return `Wasser ${w < 100 ? "< 100" : Math.round(w / 50) * 50} m`;
}

export interface Fatigue {
  /** Aktuelle (ggf. simulierte) Uhrzeit */
  now: Date;
  /** Heute schon gefahrene km */
  kmToday: number;
}

export interface Budget {
  /** Wunschdistanz bis zum Schlafplatz (effektive km) */
  idealKm: number;
  /** Mehr sollte es nicht werden */
  limitKm: number;
  hint: string;
}

export const CAMP_HOUR = 15.5;
export const LATEST_HOUR = 18.5;
const SPEED = 10; // km/h inkl. kleiner Pausen, Familie mit Anhänger/Kindersitz

export function budgetFor(f: Fatigue, s: Pick<StageSettings, "targetKm" | "maxKm">): Budget {
  const h = f.now.getHours() + f.now.getMinutes() / 60;
  const tired = Math.min(0.3, f.kmToday / 150); // Tempo sinkt mit den Kilometern
  const v = SPEED * (1 - tired);
  const timeIdeal = Math.max(0, (CAMP_HOUR - h) * v);
  const timeHard = Math.max(0, (LATEST_HOUR - h) * v);
  const leftTarget = Math.max(0, s.targetKm - f.kmToday);
  const leftMax = Math.max(0, s.maxKm - f.kmToday);
  let ideal = Math.min(timeIdeal, leftTarget);
  let limit = Math.min(timeHard, leftMax);
  let hint = `Noch ca. ${Math.round(ideal)} km bis zur Camp-Zeit um 15:30 (${Math.round(f.kmToday)} km heute schon gefahren).`;
  if (ideal < 3) {
    ideal = 0;
    limit = Math.max(limit, 8);
    hint = h >= CAMP_HOUR || f.kmToday >= s.targetKm
      ? "Für heute ist es genug: nächsten brauchbaren Schlafplatz nehmen."
      : "Wenig Reserve: eher etwas Nahes wählen.";
  }
  return { idealKm: ideal, limitKm: Math.max(limit, ideal), hint };
}

export interface Candidate {
  poi: Poi;
  /** Weg bis dorthin in km (inkl. Umweg) */
  distKm: number;
  /** Höhenmeter bergauf auf dem Weg dorthin */
  up: number;
  offKm: number;
}

export interface Suggestion extends Candidate {
  effKm: number;
  score: number;
  water: string;
  note: string;
}

export function rankSleep(cands: Candidate[], b: Budget, index: PoiIndex | null, hmPerKm: number, max = 5): Suggestion[] {
  const out: Suggestion[] = [];
  for (const c of cands) {
    if (!isSleepSpot(c.poi) || c.distKm < 0.2) continue;
    const effKm = c.distKm + c.up / hmPerKm;
    if (effKm > b.limitKm + 8) continue;
    let score = ((effKm - b.idealKm) / 5) ** 2;
    if (effKm > b.limitKm) score += ((effKm - b.limitKm) / 2) ** 2 * 10;
    score += (SLEEP_PENALTY[c.poi.cat] ?? 5) + waterPenalty(c.poi, index) + qualityPenalty(c.poi) + wildBonus(c.poi, index) + c.offKm * 1.5;
    const note = effKm > b.limitKm ? "weiter als empfohlen" : effKm < b.idealKm - 8 && b.idealKm > 0 ? "früher Feierabend möglich" : "";
    out.push({ ...c, effKm, score, water: waterLabel(c.poi, index), note });
  }
  return out.sort((a, b) => a.score - b.score).slice(0, max);
}

/** Offizielle Schlafplätze (keine berechneten Wildcamping-Kandidaten). */
export const OFFICIAL_SLEEP_CATS = new Set(["vindskydd", "lager", "camping", "stf", "hostel", "huette"]);
/** Bis zu diesem Abstand von der Route lässt sich ein Platz von Hand als Schlafplatz festlegen. */
export const PIN_MAX_OFF_KM = 10;

export interface NearbySpot {
  poi: Poi;
  /** Luftlinie vom geplanten Schlafplatz */
  km: number;
  /** Position auf der Route (km) */
  alongKm: number;
  /** Abstand zur Route */
  offKm: number;
}

/**
 * Offizielle Zeltplätze, Vindskydd, Campingplätze und Hütten im Umkreis eines Punktes,
 * mit Luftlinie und Abstand zur Route. Plätze ohne Zelterlaubnis (tents=no) fehlen.
 */
export function officialAround(
  index: PoiIndex | null,
  center: [number, number],
  radiusKm: number,
  line: LonLat[],
  cum: number[],
  excludeId?: number,
  /** Routen-km des Mittelpunkts: Projektion nur im Abschnitt ± (Radius + 20 km), sonst ganze Route */
  nearKm?: number,
): NearbySpot[] {
  if (!index || line.length < 2) return [];
  const span = radiusKm + 20;
  const from = nearKm === undefined ? 0 : Math.max(0, indexAtKm(cum, nearKm - span) - 1);
  const to = nearKm === undefined ? line.length - 1 : Math.min(line.length - 1, indexAtKm(cum, nearKm + span));
  return index
    .nearest(center, OFFICIAL_SLEEP_CATS as Set<any>, radiusKm, 200)
    .filter((r) => r.poi.id !== excludeId && isSleepSpot(r.poi))
    .map((r) => {
      const pr = projectOnLine([r.poi.lon, r.poi.lat], line, cum, from, to);
      return { poi: r.poi, km: r.km, alongKm: pr.alongKm, offKm: pr.offKm };
    });
}
