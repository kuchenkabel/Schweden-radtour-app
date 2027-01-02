import { climb, indexAtKm, steepSections, type LonLat, type SteepSection } from "./geo";
import { PIN_MAX_OFF_KM } from "./sleep";
import { CAT_INFO, isSleepSpot, tentInfo, type Poi, type RoutePoi } from "./pois";

export interface StageSettings {
  minKm: number;
  maxKm: number;
  targetKm: number;
  /** Nach so vielen Fahrtagen ein Ruhetag (0 = keine Ruhetage) */
  restAfter: number;
  /** Verfügbare Tage gesamt (inkl. Ruhetage) */
  days: number;
  /** Höhenmeter, die einem zusätzlichen Kilometer entsprechen (Anhänger + Kind: 50) */
  hmPerKm: number;
  /** Maximaler Abstand eines Schlafplatzes von der Route in km */
  sleepCorridorKm: number;
  /** Warnung ab so vielen Höhenmetern bergauf pro Etappe */
  maxUp: number;
  /** Warnung bei Anstiegen ab dieser Steigung in % */
  steepPct: number;
}

export const DEFAULT_SETTINGS: StageSettings = {
  minKm: 30,
  maxKm: 50,
  targetKm: 40,
  restAfter: 4,
  days: 21,
  hmPerKm: 50,
  sleepCorridorKm: 3,
  maxUp: 400,
  steepPct: 6,
};

export interface Stage {
  day: number;
  fromKm: number;
  toKm: number;
  km: number;
  up: number;
  down: number;
  /** km + Höhenmeter-Zuschlag */
  effKm: number;
  end: Poi | null;
  endOffKm: number;
  lunch: Poi | null;
  /** Steile Anstiege in dieser Etappe (km ab Routenstart) */
  steep: SteepSection[];
  warnings: string[];
}

export interface DayPlan {
  type: "ride" | "rest";
  stage?: Stage;
  day: number;
}

import { SLEEP_PENALTY } from "./sleep";

/** Wildplätze weiter weg von der Route werden nicht eingeplant (niemand weist den Weg dorthin). */
export const MAX_WILD_OFF_KM = 1;

/** Kommt der Schlafplatz bei diesem Abstand zur Route in Frage? */
export const inReach = (p: Poi, offKm: number, corridorKm: number) =>
  !p.x?.boat && !p.x?.lim && p.x?.chk !== "w" && offKm <= (p.cat === "zeltplatz" ? Math.min(corridorKm, MAX_WILD_OFF_KM) : corridorKm);

/** Zuschlag für den Abstand zur Route: nur für Plätze im Wald, am strengsten für Wildplätze. */
export function offPenalty(p: Poi, offKm: number): number {
  const over = Math.max(0, offKm - 0.3);
  // Wildplatz: möglichst direkt an der Route
  if (p.cat === "zeltplatz") return 2 + Math.max(0, offKm - 0.15) * 8 + Math.max(0, (Number(p.x?.ac) || 0) - 100) / 100;
  // Campingplätze, Hostels: Straße und Schilder vorhanden, der Umweg zählt schon in den km
  return p.cat === "vindskydd" || p.cat === "lager" || p.cat === "huette" ? over * 3 : 0;
}

/** Plätze für einen Ruhetag (Dusche, Waschmaschine) und Zuschlag, wenn der Ruhetag woanders läge. */
const REST_OK = new Set<string>(["camping", "stf", "hostel", "huette"]);
const REST_WILD_COST = 12;

interface Node { km: number; poi: Poi | null; off: number }

/**
 * Teilt eine Route in Tagesetappen, die jeweils an einem Schlafplatz enden.
 * Dynamische Programmierung über alle Schlafplatz-Kandidaten entlang der Route.
 * `pinned`: POI-IDs, die als Etappenende gesetzt sein müssen (manuell verschoben).
 */
export function planStages(
  line: LonLat[],
  cum: number[],
  routePois: RoutePoi[],
  settings: StageSettings = DEFAULT_SETTINGS,
  pinned: number[] = [],
  /** Zusätzlicher Zuschlag je Schlafplatz (z. B. Wassernähe), kleiner = besser */
  extra: (p: Poi) => number = () => 0,
  /** Plätze ohne brauchbare Zufahrt (gepinnte bleiben) */
  avoid: Set<number> = new Set(),
): Stage[] {
  const total = cum[cum.length - 1];
  if (!(total > 0)) return [];
  const pinnedIds = new Set(pinned);
  const sleepers = routePois.filter(
    (r) => (pinnedIds.has(r.poi.id) ? r.offKm <= Math.max(settings.sleepCorridorKm, PIN_MAX_OFF_KM)
      : isSleepSpot(r.poi) && !avoid.has(r.poi.id) && inReach(r.poi, r.offKm, settings.sleepCorridorKm)) && r.alongKm > 1 && r.alongKm < total - 1,
  );
  const nodes: Node[] = [{ km: 0, poi: null, off: 0 }];
  for (const r of sleepers) nodes.push({ km: r.alongKm, poi: r.poi, off: r.offKm });
  nodes.push({ km: total, poi: null, off: 0 });
  nodes.sort((a, b) => a.km - b.km);

  const pinnedSet = new Set(pinned);
  const isPinned = (n: Node) => !!n.poi && pinnedSet.has(n.poi.id);

  // Höhenmeter-Präfixsummen für schnelle Etappen-Steigung
  const upPrefix = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1][2], b = line[i][2];
    const d = a !== undefined && b !== undefined ? Math.max(0, b - a) : 0;
    upPrefix[i] = upPrefix[i - 1] + d;
  }
  const upBetween = (fromKm: number, toKm: number) =>
    (upPrefix[indexAtKm(cum, toKm)] - upPrefix[indexAtKm(cum, fromKm)]) * 0.7; // 0,7: Rauschen grob herausrechnen

  const S = settings;
  const edgeCost = (a: Node, b: Node): number => {
    const km = b.km - a.km + b.off; // Umweg zum Schlafplatz zählt mit
    const eff = km + upBetween(a.km, b.km) / S.hmPerKm;
    let c = ((eff - S.targetKm) / 5) ** 2;
    if (eff > S.maxKm) c += ((eff - S.maxKm) / 2) ** 2 * 10;
    const isLast = b.poi === null;
    if (eff < S.minKm && !isLast) c += ((S.minKm - eff) / 3) ** 2 * 4;
    if (b.poi) c += (SLEEP_PENALTY[b.poi.cat] ?? 5) + (b.poi.cat === "vindskydd" && !b.poi.x?.ver ? 1.5 : 0) + extra(b.poi) + offPenalty(b.poi, b.off);
    c += 4; // Grundkosten pro Tag: weniger Etappen bevorzugt, wenn sonst gleich
    return c;
  };

  // DP mit Fenster: nur Kanten bis maxKm * 1.6, damit O(n * k). Zustand je Knoten: Fahrtage seit dem
  // letzten Ruhetag, damit der Ruhetag auf einen Platz mit Dusche fällt und nicht in den Wald.
  const n = nodes.length;
  const R = S.restAfter > 0 ? S.restAfter : 1;
  const best = new Float64Array(n * R).fill(Infinity);
  const prev = new Int32Array(n * R).fill(-1);
  best[0] = 0;
  const relax = (i: number, j: number, extraCost: number) => {
    const base = edgeCost(nodes[i], nodes[j]) + extraCost;
    for (let r = 0; r < R; r++) {
      if (best[i * R + r] === Infinity) continue;
      const restNext = S.restAfter > 0 && r + 1 === R && nodes[j].poi;
      const c = best[i * R + r] + base + (restNext && !REST_OK.has(nodes[j].poi!.cat) ? REST_WILD_COST : 0);
      const to = j * R + ((r + 1) % R);
      if (c < best[to]) { best[to] = c; prev[to] = i * R + r; }
    }
  };
  const reached = (i: number) => { for (let r = 0; r < R; r++) if (best[i * R + r] < Infinity) return true; return false; };
  const window = S.maxKm * 1.6;
  for (let j = 1; j < n; j++) {
    for (let i = j - 1; i >= 0; i--) {
      if (nodes[j].km - nodes[i].km > window) break;
      relax(i, j, 0);
      // Kein gepinnter Knoten darf übersprungen werden
      if (isPinned(nodes[i])) break;
    }
    // Lücke ohne Schlafplatz im Fenster: notfalls direkt von der nächsten erreichbaren Stelle
    if (!reached(j)) {
      for (let i = j - 1; i >= 0; i--) if (reached(i)) { relax(i, j, 100); break; }
    }
  }

  const path: number[] = [];
  let at = (n - 1) * R;
  for (let r = 1; r < R; r++) if (best[(n - 1) * R + r] < best[at]) at = (n - 1) * R + r;
  for (; at >= 0; at = prev[at]) {
    path.push(Math.floor(at / R));
    if (at < R) break;
  }
  path.reverse();

  const allSteep = steepSections(line, cum, settings.steepPct ?? 6);
  const lunchCands = routePois.filter((r) => r.poi.cat === "badplats" && r.offKm <= 1.5);
  const stages: Stage[] = [];
  for (let s = 1; s < path.length; s++) {
    const a = nodes[path[s - 1]], b = nodes[path[s]];
    const iFrom = indexAtKm(cum, a.km), iTo = indexAtKm(cum, b.km);
    const { up, down } = climb(line, iFrom, iTo);
    const km = b.km - a.km + b.off;
    const effKm = km + up / S.hmPerKm;
    // Mittagspause: Badestelle möglichst nahe 55 % der Etappe
    const ideal = a.km + (b.km - a.km) * 0.55;
    let lunch: Poi | null = null, lunchD = Infinity;
    for (const r of lunchCands) {
      if (r.alongKm < a.km + (b.km - a.km) * 0.3 || r.alongKm > a.km + (b.km - a.km) * 0.8) continue;
      const d = Math.abs(r.alongKm - ideal) + r.offKm * 2;
      if (d < lunchD) { lunchD = d; lunch = r.poi; }
    }
    const warnings: string[] = [];
    if (effKm > S.maxKm) warnings.push(`Lang: ${Math.round(effKm)} km inkl. Höhenmeter`);
    const maxUp = S.maxUp ?? 400;
    if (up > maxUp) warnings.push(`${up} Höhenmeter (mehr als ${maxUp})`);
    const steep = allSteep.filter((x) => x.toKm > a.km && x.fromKm < b.km);
    for (const x of steep.slice(0, 3))
      warnings.push(`Steil bei km ${Math.round(x.fromKm - a.km)}: bis ${String(x.maxPct).replace(".", ",")} % auf ${Math.max(100, Math.round((x.toKm - x.fromKm) * 1000 / 50) * 50)} m (${x.gainM} Hm)`);
    if (steep.length > 3) warnings.push(`… und ${steep.length - 3} weitere steile Stellen`);
    if (!b.poi && s < path.length - 1) warnings.push("Kein Schlafplatz gefunden");
    if (b.off > 1.5) warnings.push(`Schlafplatz ${b.off.toFixed(1)} km abseits`);
    stages.push({
      day: s, fromKm: a.km, toKm: b.km, km, up, down, effKm, end: b.poi, endOffKm: b.off, lunch, steep, warnings,
    });
  }
  return stages;
}

/** Fügt Ruhetage ein und nummeriert die Tage. */
export function toDayPlan(stages: Stage[], restAfter: number): DayPlan[] {
  const out: DayPlan[] = [];
  let day = 1, ridden = 0;
  stages.forEach((stage, i) => {
    const restNext = restAfter > 0 && ridden + 1 === restAfter && i < stages.length - 1;
    const warnings = [...(stage.warnings ?? [])];
    if (restNext && stage.end && !REST_OK.has(stage.end.cat)) warnings.push("Ruhetag folgt: besser ein Campingplatz mit Duschen und Waschmaschine");
    if (stage.end && tentInfo(stage.end) === "nein") warnings.push("Campingplatz erlaubt laut Karte keine Zelte (nur Wohnmobile) – anderen Platz wählen");
    else if (restNext && stage.end && tentInfo(stage.end) === "unbekannt") warnings.push("Ruhetag: Ob Zelte erlaubt sind, ist nicht eingetragen – vorher beim Campingplatz anfragen");
    out.push({ type: "ride", stage: { ...stage, day, warnings }, day });
    day++;
    ridden++;
    if (restNext) {
      out.push({ type: "rest", day });
      day++;
      ridden = 0;
    }
  });
  return out;
}

/** Alternative Schlafplätze rund um ein Etappenende (für manuelles Verschieben). */
export function alternativesNear(routePois: RoutePoi[], km: number, rangeKm = 12, corridorKm = 3): RoutePoi[] {
  return routePois
    .filter((r) => isSleepSpot(r.poi) && inReach(r.poi, r.offKm, corridorKm) && Math.abs(r.alongKm - km) <= rangeKm)
    .sort((a, b) => Math.abs(a.alongKm - km) - Math.abs(b.alongKm - km));
}

export interface FitResult {
  days: DayPlan[];
  /** Tatsächlich verwendete Wunsch-km pro Tag */
  targetKm: number;
  /** Passt der Plan in die verfügbaren Tage? */
  fits: boolean;
}

/**
 * Plant so, dass die Route in die verfügbaren Tage (Start- bis Enddatum, inkl. Ruhetage) passt:
 * reicht die Zeit mit den Wunsch-km nicht, werden sie schrittweise bis „höchstens“ angehoben.
 * Passt es schon, bleibt alles wie gewünscht (übrige Tage sind Puffer).
 */
export function fitToDays(run: (s: StageSettings) => DayPlan[], settings: StageSettings, available: number): FitResult {
  let days = run(settings);
  if (days.length <= available || !(available > 0)) return { days, targetKm: settings.targetKm, fits: days.length <= available };
  let best: FitResult = { days, targetKm: settings.targetKm, fits: false };
  for (let t = settings.targetKm + 2; t <= settings.maxKm + 1e-9; t += 2) {
    days = run({ ...settings, targetKm: t });
    if (days.length < best.days.length) best = { days, targetKm: t, fits: false };
    if (days.length <= available) return { days, targetKm: t, fits: true };
  }
  if (settings.maxKm > settings.targetKm && best.targetKm !== settings.maxKm) {
    days = run({ ...settings, targetKm: settings.maxKm });
    if (days.length < best.days.length) best = { days, targetKm: settings.maxKm, fits: days.length <= available };
  }
  return best;
}
