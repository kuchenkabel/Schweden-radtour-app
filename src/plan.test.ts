import { describe, expect, it, vi } from "vitest";
vi.mock("./store", () => ({ load: async (_k: string, fb: unknown) => fb, save: async () => {} }));
import { addDays, daysInclusive, emptyPlan, importPlanFile, normalizePlan, syncTripDates, tripDays } from "./plan";
import { DEFAULT_SETTINGS } from "./stages";

describe("Plan robust laden", () => {
  it("ergänzt fehlende Einstellungen und Listen", () => {
    const p = normalizePlan({ name: "X", line: [[1, 2]] } as any);
    expect(p.settings).toEqual(DEFAULT_SETTINGS);
    expect(p.pinned).toEqual([]);
    expect(p.waypoints).toEqual([]);
    expect(p.name).toBe("X");
  });
  it("behält vorhandene Einstellungen", () => {
    const p = normalizePlan({ settings: { ...DEFAULT_SETTINGS, restAfter: 99 } } as any);
    expect(p.settings.restAfter).toBe(99);
  });
  it("übersteht Unsinn", () => {
    expect(normalizePlan(null).line).toEqual([]);
    expect(normalizePlan({ line: "kaputt" } as any).line).toEqual([]);
  });
  it("Import ohne Einstellungen", () => {
    const { plan } = importPlanFile(JSON.stringify({ kind: "schweden-radtour-plan", plan: { line: [[1, 2], [3, 4]] } }));
    expect(plan.settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe("Reisezeitraum (Start- und Enddatum)", () => {
  it("neuer Plan: 17.7. bis 6.8.2027 = 21 Tage", () => {
    const p = emptyPlan();
    expect(p.startDate).toBe("2027-07-17");
    expect(p.endDate).toBe("2027-08-06");
    expect(tripDays(p)).toBe(21);
  });
  it("alter Plan mit „Tage gesamt“ bekommt ein passendes Enddatum", () => {
    const p = normalizePlan({ startDate: "2027-07-10", settings: { ...DEFAULT_SETTINGS, days: 18 } } as any);
    expect(p.endDate).toBe("2027-07-27");
    expect(tripDays(p)).toBe(18);
    expect(p.settings.days).toBe(18);
  });
  it("Enddatum bestimmt die Tage, settings.days zieht mit (für ältere Apps und die Übersicht)", () => {
    const p = normalizePlan({ startDate: "2027-07-17", endDate: "2027-08-06", settings: { ...DEFAULT_SETTINGS, days: 5 } } as any);
    expect(p.settings.days).toBe(21);
  });
  it("Ende vor dem Start wird auf einen Tag begrenzt", () => {
    const p = normalizePlan({ startDate: "2027-07-17", endDate: "2027-07-01" } as any);
    expect(p.endDate).toBe("2027-07-17");
    expect(tripDays(p)).toBe(1);
  });
  it("ohne Startdatum gilt weiter „Tage gesamt“", () => {
    const p = normalizePlan({ startDate: "", settings: { ...DEFAULT_SETTINGS, days: 12 } } as any);
    expect(p.startDate).toBeUndefined();
    expect(p.endDate).toBeUndefined();
    expect(tripDays(p)).toBe(12);
  });
  it("Monatswechsel und Datumsrechnung ohne Zeitzonenfehler", () => {
    expect(addDays("2027-07-31", 1)).toBe("2027-08-01");
    expect(daysInclusive("2027-07-17", "2027-07-17")).toBe(1);
    expect(syncTripDates(normalizePlan({ startDate: "2027-07-17", endDate: "2027-09-30" } as any)).endDate).toBe("2027-09-14");
  });
});
