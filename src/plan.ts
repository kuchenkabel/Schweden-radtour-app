import type { PinRef } from "./official";
import type { LonLat } from "./geo";
import type { RouteProfile } from "./route";
import { DEFAULT_SETTINGS, type StageSettings } from "./stages";
import { load, save } from "./store";

export interface Person {
  name: string;
  birth?: string;
  allergies?: string;
  meds?: string;
  blood?: string;
  notes?: string;
}

export interface TourPlan {
  version: 1;
  name: string;
  /** Erster Radtag (JJJJ-MM-TT) */
  startDate?: string;
  /** Letzter Radtag (JJJJ-MM-TT); `settings.days` wird daraus abgeleitet (für ältere App-Versionen) */
  endDate?: string;
  waypoints: LonLat[];
  line: LonLat[];
  /** Index jedes Wegpunkts in `line` (Abschnittsgrenzen) */
  cuts?: number[];
  /** Je Abschnitt: fest (z.B. aus GPX) statt neu berechenbar */
  legFixed?: boolean[];
  /** Routing-Profil */
  profile?: RouteProfile;
  settings: StageSettings;
  pinned: number[];
  /** Lage der fixierten Plätze, weil sich ids mit jedem Datenupdate verschieben */
  pinnedAt?: PinRef[];
  /** Erledigte Etappen (Tag-Nr.) */
  done: number[];
  updated: string;
}

export function emptyPlan(): TourPlan {
  return {
    version: 1,
    name: "Schweden 2027",
    startDate: "2027-07-17",
    endDate: "2027-08-06",
    waypoints: [],
    line: [],
    settings: { ...DEFAULT_SETTINGS },
    pinned: [],
    done: [],
    updated: new Date().toISOString(),
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
export const isIsoDate = (v: unknown): v is string => typeof v === "string" && ISO.test(v) && !isNaN(utc(v));

/** Datum + n Tage (JJJJ-MM-TT, ohne Zeitzonen-Fallen). */
export function addDays(iso: string, n: number): string {
  return new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
}

/** Tage von Start bis Ende, beide eingeschlossen (17.7.–6.8. = 21). */
export function daysInclusive(start: string, end: string): number {
  return Math.round((utc(end) - utc(start)) / 86400000) + 1;
}

/** Verfügbare Tage der Reise: aus Start- und Enddatum, sonst die alte Zahl „Tage gesamt“. */
export function tripDays(p: Pick<TourPlan, "startDate" | "endDate" | "settings">): number {
  if (isIsoDate(p.startDate) && isIsoDate(p.endDate)) return Math.max(1, daysInclusive(p.startDate, p.endDate));
  return p.settings.days;
}

/**
 * Start- und Enddatum stimmig halten: Enddatum aus „Tage gesamt“ ergänzen (alte Pläne),
 * Ende nie vor dem Start, und `settings.days` aus den Daten ableiten.
 */
export function syncTripDates(p: TourPlan): TourPlan {
  const days = Math.min(60, Math.max(1, Math.round(p.settings.days) || DEFAULT_SETTINGS.days));
  if (!isIsoDate(p.startDate)) return { ...p, startDate: undefined, settings: { ...p.settings, days } };
  let end = isIsoDate(p.endDate) ? p.endDate : addDays(p.startDate, days - 1);
  if (daysInclusive(p.startDate, end) < 1) end = p.startDate;
  if (daysInclusive(p.startDate, end) > 60) end = addDays(p.startDate, 59);
  return { ...p, endDate: end, settings: { ...p.settings, days: daysInclusive(p.startDate, end) } };
}

/** Ergänzt fehlende Felder (alte Versionen, Import, Sync), damit die App nie an einem halben Plan scheitert. */
export function normalizePlan(p: Partial<TourPlan> | null | undefined): TourPlan {
  const base = emptyPlan();
  if (!p || typeof p !== "object") return base;
  const arr = <T>(v: unknown, fb: T[]): T[] => (Array.isArray(v) ? (v as T[]) : fb);
  return syncTripDates({
    ...base,
    ...p,
    version: 1,
    waypoints: arr(p.waypoints, []),
    line: arr(p.line, []),
    cuts: Array.isArray(p.cuts) ? p.cuts : undefined,
    legFixed: Array.isArray(p.legFixed) ? p.legFixed : undefined,
    profile: p.profile === "trekking" || p.profile === "familie-flach" || p.profile === "familie-ruhig" ? p.profile : "familie",
    pinned: arr(p.pinned, []),
    pinnedAt: arr(p.pinnedAt, []),
    done: arr(p.done, []),
    settings: { ...DEFAULT_SETTINGS, ...(p.settings && typeof p.settings === "object" ? p.settings : {}) },
    // Alter Plan ohne Enddatum: aus „Tage gesamt“ ableiten (nicht das Standard-Enddatum übernehmen)
    endDate: "endDate" in p ? p.endDate : undefined,
    startDate: "startDate" in p ? p.startDate : base.startDate,
  });
}

export const loadPlan = async () => normalizePlan(await load<TourPlan | null>("plan", null));
export const savePlan = (p: TourPlan) => save("plan", { ...p, updated: new Date().toISOString() });

export const loadPeople = () =>
  load<Person[]>("people", [{ name: "Erwachsene/r 1" }, { name: "Erwachsene/r 2" }, { name: "Kind 13 J." }, { name: "Kind 8 J." }, { name: "Kleinkind" }]);
export const savePeople = (p: Person[]) => save("people", p);

export const loadChecks = () => load<Record<string, boolean>>("checks", {});
export const saveChecks = (c: Record<string, boolean>) => save("checks", c);
export const loadCustomItems = () => load<{ id: string; group: string; title: string }[]>("customItems", []);
export const saveCustomItems = (c: { id: string; group: string; title: string }[]) => save("customItems", c);

/** Datei-Format zum Teilen zwischen den Handys. */
export function exportPlanFile(plan: TourPlan, extras: { checks?: Record<string, boolean> } = {}): string {
  return JSON.stringify({ kind: "schweden-radtour-plan", plan, ...extras });
}

export function importPlanFile(text: string): { plan: TourPlan; checks?: Record<string, boolean> } {
  const j = JSON.parse(text);
  if (j.kind !== "schweden-radtour-plan" || !j.plan?.line) throw new Error("Keine Plan-Datei dieser App");
  return { plan: normalizePlan(j.plan), checks: j.checks };
}
