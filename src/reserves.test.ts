import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PoiIndex } from "./pois";
import { applyLagerplaetze } from "./official";
import { avoidAuto, reservesAt, setReserves, sleepVerdict } from "./reserves";

const cats = ["vindskydd", "zeltplatz", "lager", "camping"];
const idx = (pois: any[][]) => new PoiIndex({ cats, pois });
const at = (cat: number, lat: number, lon: number, x: Record<string, string> = {}) => [cat, Math.round(lat * 1e5), Math.round(lon * 1e5), "", x];

// Quadrat 13.00–13.10 / 57.00–57.10 mit Loch 13.04–13.06 / 57.04–57.06
const sq = (w: number, s: number, e: number, n: number) => {
  const pts = [[w, s], [e, s], [e, n], [w, n], [w, s]].map(([x, y]) => [Math.round(x * 1e5), Math.round(y * 1e5)]);
  return pts.flatMap((p, i) => (i ? [p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]] : p));
};
const area = (id: string, rule: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Gebiet ${id}`, typ: "Naturreservat", rule, check: "hand", bbox: [13, 57, 13.1, 57.1], rings: [sq(13, 57, 13.1, 57.1), sq(13.04, 57.04, 13.06, 57.06)], ...extra,
});

describe("Schutzgebietsregeln", () => {
  it("findet Punkte in der Fläche, nicht im Loch und nicht außerhalb", () => {
    setReserves({ v: 1, gebiete: [area("1", "verboten")] as any });
    expect(reservesAt(13.02, 57.02).map((r) => r.id)).toEqual(["1"]);
    expect(reservesAt(13.05, 57.05)).toEqual([]);
    expect(reservesAt(13.2, 57.02)).toEqual([]);
  });
  it("verboten: Wildplatz raus, Vindskydd nur zum Schlafen darin, offizieller Lagerplatz bleibt mit Hinweis", () => {
    setReserves({ v: 1, gebiete: [area("1", "verboten")] as any });
    const i = idx([at(1, 57.02, 13.02), at(0, 57.02, 13.03, { ver: "1" }), at(2, 57.03, 13.02, { off: "1" }), at(3, 57.02, 13.02)]);
    expect(sleepVerdict(i.all[0])?.level).toBe("forbidden");
    expect(sleepVerdict(i.all[1])?.level).toBe("warn");
    expect(sleepVerdict(i.all[1])?.text).toContain("nur im Vindskydd");
    expect(avoidAuto(i.all[1])).toBe(false); // von der Behörde bestätigt
    expect(avoidAuto(idx([at(0, 57.02, 13.03)]).all[0])).toBe(true); // nur OSM
    expect(sleepVerdict(i.all[2])?.level).toBe("warn");
    expect(sleepVerdict(i.all[3])).toBeNull(); // Campingplatz: Betreiber regelt
  });
  it("nur Lagerplätze: Behörden-Vindskydd ok, OSM-Vindskydd nicht automatisch, Wildplatz verboten", () => {
    setReserves({ v: 1, gebiete: [area("1", "lager", { n: 2 })] as any });
    const i = idx([at(0, 57.02, 13.02, { ver: "1" }), at(0, 57.02, 13.03), at(1, 57.02, 13.02)]);
    expect(sleepVerdict(i.all[0])?.level).toBe("ok");
    expect(sleepVerdict(i.all[0])?.text).toContain("höchstens 2 Nächte");
    expect(sleepVerdict(i.all[1])?.level).toBe("warn");
    expect(avoidAuto(i.all[1])).toBe(true);
    expect(avoidAuto(i.all[0])).toBe(false);
    expect(sleepVerdict(i.all[2])?.level).toBe("forbidden");
  });
  it("kurz und frei sind erlaubt; das strengste überlappende Gebiet gewinnt", () => {
    setReserves({ v: 1, gebiete: [area("1", "kurz", { n: 1 }), area("2", "frei")] as any });
    const p = idx([at(1, 57.02, 13.02)]).all[0];
    expect(sleepVerdict(p)?.level).toBe("ok");
    setReserves({ v: 1, gebiete: [area("1", "frei"), area("2", "verboten")] as any });
    expect(sleepVerdict(p)?.area?.id).toBe("2");
  });
});

describe("Echte Regeldatei", () => {
  const file = JSON.parse(readFileSync("public/data/schutzgebiete.json", "utf8"));
  it("Fegen: nur auf den Lagerplätzen, die geprüften Lagerplätze sind erlaubt", () => {
    setReserves(file);
    const i = idx([at(1, 57.20481, 13.14934)]);
    applyLagerplaetze(i);
    expect(sleepVerdict(i.all[0])?.area?.name).toBe("Fegen");
    expect(sleepVerdict(i.all[0])?.level).toBe("forbidden");
    const backa = i.all.find((p) => p.name === "Lägerplats Backa Södra")!;
    expect(sleepVerdict(backa)?.level).toBe("ok");
  });
  it("hat Regeln für den ganzen Korridor bis Göteborg", () => {
    expect(file.gebiete.length).toBeGreaterThan(800);
    expect(file.gebiete.every((g: any) => ["verboten", "lager", "kurz", "frei", "unklar"].includes(g.rule))).toBe(true);
  });
});
