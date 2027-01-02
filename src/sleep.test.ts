import { describe, expect, it } from "vitest";
import { budgetFor, officialAround, qualityPenalty, rankSleep, spotNote, waterPenalty, wildBonus } from "./sleep";
import { cumulativeKm } from "./geo";
import { PoiIndex, poisAlongRoute, withPinned, type Poi } from "./pois";

const poi = (id: number, cat: Poi["cat"], x: Record<string, string> = {}): Poi => ({ id, cat, lon: 13, lat: 56, name: "n" + id, x });
const S = { targetKm: 40, maxKm: 50 };
const at = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };

describe("Schlafplätze", () => {
  it("Wildplatz: Wiese und Vindskydd in der Nähe werden bevorzugt", () => {
    const idx = new PoiIndex({ cats: ["vindskydd"], pois: [[0, 5600200, 1300000, "V"]] });
    const wald = poi(901, "zeltplatz", { gr: "Kiefernwald" }), wiese = poi(902, "zeltplatz", { gr: "Wiese/offenes Gras" });
    expect(wildBonus(wiese, null)).toBeLessThan(wildBonus(wald, null));
    expect(wildBonus({ ...wiese, id: 903 }, idx)).toBeLessThan(wildBonus({ ...wiese, id: 904, lat: 57 }, idx));
    expect(spotNote({ ...wiese, id: 905 }, idx)).toBe("🌾 Wiese · ⛺ Schutzhütte/Zeltplatz in 200 m");
  });
  it("Wildplatz im Schutzgebiet wird nicht von selbst bevorzugt, auch nicht als Wiese", () => {
    const wald = poi(910, "zeltplatz", { gr: "Kiefernwald", sc: "60" }), wiese = poi(911, "zeltplatz", { gr: "Wiese/offenes Gras", sc: "80", res: "1" });
    expect(qualityPenalty(wiese) + wildBonus(wiese, null)).toBeGreaterThan(qualityPenalty(wald) + wildBonus(wald, null));
  });
  it("Wasser: Zeltplatz am See besser als ohne Wasser, Campingplatz neutral", () => {
    expect(waterPenalty(poi(1, "zeltplatz", { wa: "40" }), null)).toBeLessThan(0);
    expect(waterPenalty(poi(2, "zeltplatz", { wa: "9999" }), null)).toBeGreaterThan(0);
    expect(waterPenalty(poi(3, "camping"), null)).toBe(0);
  });
  it("Morgens volle Etappe, spät und müde: nah", () => {
    expect(budgetFor({ now: at(9), kmToday: 0 }, S).idealKm).toBeGreaterThan(35);
    const late = budgetFor({ now: at(16, 30), kmToday: 45 }, S);
    expect(late.idealKm).toBe(0);
    expect(late.limitKm).toBeLessThan(15);
  });
  it("Vorschlag nach Restkilometern, Wasserplatz gewinnt bei gleicher Entfernung", () => {
    const b = budgetFor({ now: at(13), kmToday: 25 }, S); // ~15 km Rest
    const r = rankSleep(
      [
        { poi: poi(1, "zeltplatz", { wa: "9999", sc: "70" }), distKm: 15, up: 0, offKm: 0 },
        { poi: poi(2, "zeltplatz", { wa: "30", sc: "70" }), distKm: 15, up: 0, offKm: 0 },
        { poi: poi(3, "vindskydd"), distKm: 45, up: 0, offKm: 0 },
      ],
      b, null, 50,
    );
    expect(r[0].poi.id).toBe(2);
    expect(r[r.length - 1].poi.id).not.toBe(2);
  });
});

describe("Offizielle Alternativen im Umkreis", () => {
  // Route entlang 56° N von 13,0° bis 13,5° O (~31 km)
  const line: [number, number][] = [[13, 56], [13.5, 56]];
  const cum = cumulativeKm(line);
  const idx = new PoiIndex({
    cats: ["vindskydd", "camping", "zeltplatz", "lager", "badplats"],
    pois: [
      [0, 5601800, 1320000, "Vindskydd 2 km nördlich"],
      [1, 5603600, 1320000, "Camping 4 km", { tent: "yes" }],
      [1, 5601000, 1321000, "Wohnmobilplatz", { tent: "no" }],
      [2, 5600500, 1320000, "Wildplatz"],
      [3, 5590000, 1320000, "Zeltplatz 11 km südlich"],
      [4, 5600300, 1320000, "Badestelle"],
    ],
  });
  it("findet nur offizielle Plätze mit Zelterlaubnis, nach Entfernung sortiert", () => {
    const r = officialAround(idx, [13.2, 56], 5, line, cum, undefined, 12.5);
    expect(r.map((a) => a.poi.name)).toEqual(["Vindskydd 2 km nördlich", "Camping 4 km"]);
    expect(r[0].offKm).toBeCloseTo(2, 0);
    expect(r[0].alongKm).toBeCloseTo(12.5, 0);
  });
  it("größerer Radius bringt weiter entfernte Plätze", () => {
    expect(officialAround(idx, [13.2, 56], 12, line, cum).map((a) => a.poi.name)).toContain("Zeltplatz 11 km südlich");
  });
  it("festgelegter Platz abseits des Korridors kommt in die Routen-POIs", () => {
    const rp = poisAlongRoute(idx, line, 3, cum);
    expect(rp.some((r) => r.poi.name === "Camping 4 km")).toBe(false);
    const withPin = withPinned(rp, idx, line, cum, [1]);
    const pinned = withPin.find((r) => r.poi.id === 1)!;
    expect(pinned.offKm).toBeCloseTo(4, 0);
    expect(withPin.map((r) => r.alongKm)).toEqual([...withPin.map((r) => r.alongKm)].sort((a, b) => a - b));
  });
});
