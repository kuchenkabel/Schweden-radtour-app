import { describe, expect, it } from "vitest";
import { cumulativeKm, type LonLat } from "./geo";
import { PoiIndex, poisAlongRoute, withPinned } from "./pois";
import { DEFAULT_SETTINGS, fitToDays, planStages, toDayPlan } from "./stages";

// Gerade Route nach Norden, ca. 300 km, Punkte alle ~1 km
const line: LonLat[] = [];
for (let i = 0; i <= 300; i++) line.push([13.0, 55.5 + i / 111, 20]);
const cum = cumulativeKm(line);

function index(pois: [string, number][]) {
  // [Kategorie, km entlang]
  const cats = ["camping", "vindskydd", "badplats"];
  return new PoiIndex({
    cats,
    pois: pois.map(([c, km]) => [cats.indexOf(c), Math.round((55.5 + km / 111) * 1e5), 1300100, `${c}@${km}`]),
  });
}

describe("planStages", () => {
  it("teilt die Route in Etappen im 30-50-km-Fenster an Schlafplätzen", () => {
    const pts: [string, number][] = [];
    for (let km = 10; km < 300; km += 7) pts.push(["camping", km]);
    const idx = index(pts);
    const rp = poisAlongRoute(idx, line, 2, cum);
    const stages = planStages(line, cum, rp);
    expect(stages.length).toBeGreaterThanOrEqual(6);
    expect(stages.length).toBeLessThanOrEqual(10);
    for (const s of stages.slice(0, -1)) {
      expect(s.km).toBeGreaterThanOrEqual(28);
      expect(s.km).toBeLessThanOrEqual(52);
      expect(s.end?.cat).toBe("camping");
    }
    expect(stages[stages.length - 1].toKm).toBeCloseTo(cum[cum.length - 1], 1);
  });

  it("nimmt einen von Hand gewählten Platz 5 km abseits der Route", () => {
    const pts: [string, number][] = [];
    for (let km = 10; km < 300; km += 7) pts.push(["camping", km]);
    const idx = index(pts);
    // Zeltplatz ~5 km östlich der Route bei km 45
    idx.add([{ cat: "camping", lat: 55.5 + 45 / 111, lon: 13.08, name: "abseits", x: { tent: "yes" } }]);
    const id = idx.all.length - 1;
    const rp = withPinned(poisAlongRoute(idx, line, 3, cum), idx, line, cum, [id]);
    const stages = planStages(line, cum, rp, DEFAULT_SETTINGS, [id]);
    expect(stages.some((s) => s.end?.id === id)).toBe(true);
  });

  it("respektiert gepinnte Schlafplätze", () => {
    const pts: [string, number][] = [];
    for (let km = 10; km < 300; km += 7) pts.push(["camping", km]);
    const idx = index(pts);
    const rp = poisAlongRoute(idx, line, 2, cum);
    const pin = rp.find((r) => Math.abs(r.alongKm - 31) < 1)!.poi.id;
    const stages = planStages(line, cum, rp, undefined, [pin]);
    expect(stages.some((s) => s.end?.id === pin)).toBe(true);
  });

  it("setzt Mittagspause an eine Badestelle in der Etappenmitte", () => {
    const idx = index([["camping", 40], ["badplats", 22], ["camping", 80], ["badplats", 60]]);
    const short: LonLat[] = line.slice(0, 101);
    const c = cumulativeKm(short);
    const stages = planStages(short, c, poisAlongRoute(idx, short, 2, c));
    expect(stages[0].lunch?.name).toBe("badplats@22");
  });

  it("fügt Ruhetage ein", () => {
    const fake = Array.from({ length: 9 }, (_, i) => ({ day: i + 1 }) as any);
    const days = toDayPlan(fake, 4);
    expect(days.filter((d) => d.type === "rest").length).toBe(2);
    expect(days[4].type).toBe("rest");
  });
});

describe("Zelt-Erlaubnis", () => {
  const cats = ["camping", "vindskydd", "badplats"];
  const line2 = line;
  const mk = (pts: [number, string | undefined][]) =>
    new PoiIndex({
      cats,
      pois: pts.map(([km, tent], i) => [0, Math.round((55.5 + km / 111) * 1e5), 1300100, `C${i}@${km}`, tent ? { tent } : {}]),
    });

  it("Plätze mit tents=no werden nie Etappenende", () => {
    const pts: [number, string | undefined][] = [];
    for (let km = 10; km < 300; km += 7) pts.push([km, km % 2 ? "no" : "yes"]);
    const idx = mk(pts);
    const stages = planStages(line2, cum, poisAlongRoute(idx, line2, 2, cum));
    for (const s of stages.slice(0, -1)) expect(s.end?.x.tent).toBe("yes");
  });

  it("Ruhetag auf Platz ohne Angabe bekommt Hinweis", () => {
    const end = { id: 1, cat: "camping", lon: 0, lat: 0, name: "X", x: {} } as any;
    const st = Array.from({ length: 5 }, (_, i) => ({ day: i + 1, end, warnings: [] }) as any);
    const days = toDayPlan(st, 2);
    const w = days.find((d) => d.type === "ride" && d.stage!.day === 2)!.stage!.warnings;
    expect(w.some((x) => x.includes("anfragen"))).toBe(true);
  });
});

describe("Etappen passend zum Reisezeitraum", () => {
  const pts: [string, number][] = [];
  for (let km = 5; km < 300; km += 4) pts.push(["camping", km]);
  const rp = poisAlongRoute(index(pts), line, 2, cum);
  const st = { ...DEFAULT_SETTINGS, minKm: 25, targetKm: 30, maxKm: 60, restAfter: 0 };
  const run = (s: typeof st) => toDayPlan(planStages(line, cum, rp, s), s.restAfter);

  it("lässt den Plan unverändert, wenn die Tage reichen", () => {
    const f = fitToDays(run, st, 21);
    expect(f.fits).toBe(true);
    expect(f.targetKm).toBe(30);
    expect(f.days.length).toBe(run(st).length);
  });
  it("hebt die Wunsch-km an, bis die Route in die Tage passt", () => {
    const normal = run(st).length;
    const f = fitToDays(run, st, 7);
    expect(normal).toBeGreaterThan(7);
    expect(f.fits).toBe(true);
    expect(f.days.length).toBeLessThanOrEqual(7);
    expect(f.targetKm).toBeGreaterThan(30);
    expect(f.targetKm).toBeLessThanOrEqual(60);
  });
  it("meldet, wenn es selbst mit „höchstens“ nicht passt", () => {
    const f = fitToDays(run, st, 2);
    expect(f.fits).toBe(false);
    expect(f.days.length).toBeGreaterThan(2);
  });
});
