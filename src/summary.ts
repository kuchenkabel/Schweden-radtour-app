import { PACKLISTE, VOR_DER_TOUR, type CheckGroup } from "./content/checklists";
import { CAT_INFO, tentInfo, type RoutePoi } from "./pois";
import type { DayPlan } from "./stages";
import type { TourPlan } from "./plan";

/**
 * Kurzfassung des Plans für Übersichtsseiten außerhalb der App (z. B. Homeserver).
 * Wird beim Sync mit hochgeladen (Feld `summary` der Sync-Datei), aber nie übernommen:
 * Etappen und Versorgung braucht die POI-Daten, die nur die App hat.
 * Bei Formatänderungen SUMMARY_VERSION erhöhen, dann lädt die App die Kurzfassung neu hoch.
 */
export const SUMMARY_VERSION = 1;

export interface SummaryInput {
  plan: TourPlan;
  days: DayPlan[];
  routePois: RoutePoi[];
  checks: Record<string, boolean>;
  custom: { id: string; group: string; title: string }[];
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;

function lists(title: string, list: CheckGroup[], inp: SummaryInput, withDue: boolean) {
  const start = inp.plan.startDate ? new Date(inp.plan.startDate + "T12:00:00") : null;
  const groups = list.map((g) => {
    const items = [
      ...g.items.map((i) => {
        let due: string | undefined;
        if (withDue && start && i.dueDaysBefore) {
          const d = new Date(start);
          d.setDate(d.getDate() - i.dueDaysBefore);
          due = d.toISOString().slice(0, 10);
        }
        return { title: i.title, done: !!inp.checks[i.id], ...(due ? { due } : {}) };
      }),
      ...inp.custom.filter((c) => c.group === g.id).map((c) => ({ title: c.title, done: !!inp.checks[c.id] })),
    ];
    return { title: g.title, items };
  });
  return { title, groups };
}

/** null, solange die Etappen noch nicht berechnet werden können (POI-Daten noch nicht geladen). */
export function buildSummary(inp: SummaryInput): Record<string, unknown> | null {
  const line = inp.plan.line;
  if (line.length > 1 && inp.days.length === 0) return null;
  const days = inp.days.map((d) => {
    if (d.type === "rest" || !d.stage) return { day: d.day, rest: true };
    const s = d.stage;
    const e = s.end;
    return {
      day: d.day,
      fromKm: r1(s.fromKm),
      toKm: r1(s.toKm),
      km: r1(s.km),
      up: Math.round(s.up),
      down: Math.round(s.down),
      end: e ? { name: e.name || CAT_INFO[e.cat].label, cat: e.cat, label: CAT_INFO[e.cat].label, lon: r5(e.lon), lat: r5(e.lat), tent: tentInfo(e) ?? undefined, offKm: r1(s.endOffKm) } : null,
      lunch: s.lunch ? s.lunch.name || CAT_INFO[s.lunch.cat].label : undefined,
      warnings: s.warnings,
    };
  });
  const near = (cat: string) =>
    inp.routePois.filter((r) => r.poi.cat === cat && r.offKm <= 1.5).map((r) => r1(r.alongKm)).sort((a, b) => a - b);
  return {
    v: SUMMARY_VERSION,
    planUpdated: inp.plan.updated,
    made: new Date().toISOString(),
    done: inp.plan.done,
    days,
    supply: { supermarkt: near("supermarkt"), wasser: near("wasser") },
    lists: [lists("Vor der Tour", VOR_DER_TOUR, inp, true), lists("Packliste", PACKLISTE, inp, false)],
  };
}

/** Muss die Kurzfassung in der Sync-Datei erneuert werden? */
export function summaryOutdated(remote: any, local: Record<string, unknown> | null): boolean {
  if (!local) return false;
  if (!remote || typeof remote !== "object") return true;
  if (remote.v !== local.v || remote.planUpdated !== local.planUpdated) return true;
  return Array.isArray(local.days) && local.days.length > 0 && !(Array.isArray(remote.days) && remote.days.length > 0);
}
