import { describe, expect, it } from "vitest";
import { accessText, badAccess, isUnreachable, stageTrack, trimAccess, turnText } from "./access";
import { cumulativeKm, type LonLat } from "./geo";
import { planStages, type Stage } from "./stages";
import { PoiIndex, poisAlongRoute, type Poi } from "./pois";

// Gerade nach Norden, 1 Punkt je ~100 m, 100 km
const line: LonLat[] = Array.from({ length: 1001 }, (_, i) => [13, 56 + i / 1113.2]);
const cum = cumulativeKm(line);
const east = (m: number) => 13 + m / (111320 * Math.cos((56.45 * Math.PI) / 180));
const poi = (cat: Poi["cat"], lon: number, lat: number): Poi => ({ id: 1, cat, lon, lat, name: "", x: {} });

describe("Zufahrt", () => {
  // 1 km auf der Route zurück, dann 500 m nach Osten
  const routed: LonLat[] = [...line.slice(490, 501).reverse(), [east(250), line[490][1]], [east(500), line[490][1]]];
  const spot: LonLat = [east(600), line[490][1]];
  const a = trimAccess(routed, spot, line, cum, cum[500]);

  it("schneidet den Teil auf der Route ab und misst Fahr- und Fußweg", () => {
    expect(a.leaveKm).toBeCloseTo(cum[490], 1);
    expect(a.km).toBeCloseTo(0.5, 1);
    expect(a.walkM).toBeGreaterThan(90);
    expect(a.walkM).toBeLessThan(110);
  });
  it("beschreibt Abzweig und Fußweg", () => {
    const t = accessText(a, spot, line, cum, cum[400]);
    expect(t).toContain("rechts ab");
    expect(t).toContain("zu Fuß nach Osten");
    expect(turnText(350, 260)).toBe("links ab");
  });
  it("Track führt über den Abzweig zum Platz und am nächsten Tag zurück, ohne doppelte Strecke", () => {
    const end = poi("zeltplatz", spot[0], spot[1]);
    const t1 = stageTrack(line, cum, { fromKm: cum[400], toKm: cum[500], end } as Stage, null, a);
    expect(t1[t1.length - 1]).toEqual(spot);
    expect(Math.max(...t1.map((p) => p[1]))).toBeLessThan(line[491][1]);
    const t2 = stageTrack(line, cum, { fromKm: cum[500], toKm: cum[600], end: null } as Stage, { end, acc: a });
    expect(t2[0]).toEqual(spot);
    const c = cumulativeKm(t2);
    expect(c[c.length - 1]).toBeCloseTo(11.6, 0);
  });
  it("erkennt unerreichbare und zu weite Wildplätze, aber keine Netzfehler", () => {
    expect(isUnreachable("HTTP 400: target island detected for section 0")).toBe(true);
    expect(isUnreachable("HTTP 403: Forbidden")).toBe(false);
    expect(badAccess(poi("zeltplatz", 13, 56), { ...a, km: 2 })).toBe(true);
    expect(badAccess(poi("camping", 13, 56), { ...a, km: 2 })).toBe(false);
  });
  it("Planung nimmt keinen Wildplatz fern der Route, auch wenn er ideal läge", () => {
    const P = (km: number, offM: number) => [0, Math.round((56 + km / 111.32) * 1e5), Math.round(east(offM) * 1e5), `${offM}`];
    const idx = new PoiIndex({ cats: ["zeltplatz"], pois: [P(40, 2400), P(45, 200), P(70, 200)] });
    const ends = planStages(line, cum, poisAlongRoute(idx, line, 3, cum)).map((s) => s.end?.name);
    expect(ends).toContain("200");
    expect(ends).not.toContain("2400");
  });
});
