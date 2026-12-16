import { describe, expect, it } from "vitest";
import { buildSummary, summaryOutdated } from "./summary";
import { emptyPlan } from "./plan";

describe("Kurzfassung für die Übersichtsseite", () => {
  const plan = { ...emptyPlan(), line: [[13, 55, 2], [13.1, 55.1, 5]] as [number, number, number][], updated: "2026-12-16T08:00:00Z" };
  const camp = { id: 1, cat: "camping" as const, lon: 13.1234567, lat: 55.1, name: "Camping Sjö", x: { tent: "yes" } };
  const days = [
    { type: "ride" as const, day: 1, stage: { day: 1, fromKm: 0, toKm: 41.26, km: 41.26, up: 120.4, down: 80, effKm: 43, end: camp, endOffKm: 0.42, lunch: null, steep: [], warnings: [] } },
    { type: "rest" as const, day: 2 },
  ];
  it("enthält Etappen, Schlafplatz, Versorgung und Listen", () => {
    const s: any = buildSummary({
      plan, days, checks: { multitool: true }, custom: [{ id: "c1", group: "fahrrad", title: "Ersatzspeichen" }],
      routePois: [{ poi: { ...camp, id: 2, cat: "supermarkt" }, alongKm: 12.34, offKm: 0.3 }, { poi: { ...camp, id: 3, cat: "wasser" }, alongKm: 5, offKm: 3 }],
    });
    expect(s.days[0]).toMatchObject({ day: 1, km: 41.3, up: 120, end: { name: "Camping Sjö", label: "Campingplatz", tent: "ja", lon: 13.12346 } });
    expect(s.days[1]).toEqual({ day: 2, rest: true });
    expect(s.supply).toEqual({ supermarkt: [12.3], wasser: [] });
    const fahrrad = s.lists[1].groups.find((g: any) => g.title.startsWith("Fahrräder"));
    expect(fahrrad.items.find((i: any) => i.title === "Multitool").done).toBe(true);
    expect(fahrrad.items.at(-1)).toEqual({ title: "Ersatzspeichen", done: false });
  });
  it("ohne berechnete Etappen: noch keine Kurzfassung", () => {
    expect(buildSummary({ plan, days: [], routePois: [], checks: {}, custom: [] })).toBeNull();
  });
  it("veraltet erkennen", () => {
    const l = { v: 1, planUpdated: "a", days: [{}] };
    expect(summaryOutdated(undefined, l)).toBe(true);
    expect(summaryOutdated({ v: 1, planUpdated: "a", days: [{}] }, l)).toBe(false);
    expect(summaryOutdated({ v: 1, planUpdated: "b", days: [{}] }, l)).toBe(true);
    expect(summaryOutdated({ v: 1, planUpdated: "a", days: [] }, l)).toBe(true);
    expect(summaryOutdated(undefined, null)).toBe(false);
  });
});
