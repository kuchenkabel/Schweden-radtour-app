import { describe, expect, it } from "vitest";
import { applyLagerplaetze, forbiddenInReserve, resolvePins } from "./official";
import { LAGERPLAETZE } from "./content/lagerplaetze";
import { PoiIndex } from "./pois";
import { inReach } from "./stages";

const cats = ["vindskydd", "zeltplatz"];
const index = (pois: any[][]) => new PoiIndex({ cats, pois });

describe("Offizielle Lagerplätze", () => {
  it("ergänzt vorhandene Einträge ohne neue id, blendet Dubletten aus und fügt fehlende hinzu", () => {
    const idx = index([[0, 5719925, 1314945, "Backa Södra"], [0, 5719915, 1314918, "Backa Södra"], [1, 5600000, 1300000, ""]]);
    applyLagerplaetze(idx);
    const near = idx.nearest([13.14944, 57.19922], new Set(["lager", "vindskydd"] as const), 0.1);
    expect(near.map((r) => r.poi.name)).toEqual(["Lägerplats Backa Södra"]);
    expect(near[0].poi.id).toBeLessThan(2);
    expect(idx.all[2].cat).toBe("zeltplatz");
    expect(idx.all.filter((p) => p.x.off).length).toBe(LAGERPLAETZE.length);
  });
  it("gleicher Name mit anderer Lage steht nur einmal in der Liste", () => {
    const idx = index([[0, 5719277, 1306568, "Götshult lägerplats"]]);
    applyLagerplaetze(idx);
    const near = idx.nearest([13.07, 57.19], new Set(["lager", "vindskydd"] as const), 1);
    expect(near.filter((r) => /Götshult/.test(r.poi.name)).length).toBe(1);
  });
  it("Ramsäng (Zufahrt unsicher) wird nie automatisch eingeplant", () => {
    const idx = index([]);
    applyLagerplaetze(idx);
    const p = (n: string) => idx.all.find((q) => q.name.includes(n))!;
    expect(inReach(p("Ramsäng"), 0.1, 3)).toBe(false);
    expect(inReach(p("Grävlingabacken"), 0.1, 3)).toBe(true);
  });
  it("im Reservat Fegen sind nur offizielle Lagerplätze erlaubt", () => {
    const idx = index([[0, 5711613, 1304402, "Linjeviks badplats"], [0, 5600000, 1300000, "anderswo"]]);
    applyLagerplaetze(idx);
    expect(forbiddenInReserve(idx.all[0], true)).toBe(true);
    expect(forbiddenInReserve(idx.all[0], false)).toBe(false);
    expect(forbiddenInReserve(idx.all[1], true)).toBe(false);
    expect(forbiddenInReserve(idx.all.find((p) => p.x.off)!, true)).toBe(false);
  });
});

describe("Fixierte Plätze bei Datenupdates", () => {
  const alt = index([[0, 5600000, 1300000, "A"], [0, 5610000, 1300000, "B"]]);
  it("findet den Platz wieder, wenn sich die id verschiebt", () => {
    const first = resolvePins([1], [], alt);
    const neu = index([[0, 5500000, 1300000, "Neu"], [0, 5600000, 1300000, "A"], [0, 5610000, 1300000, "B"]]);
    const r = resolvePins(first.pinned, first.refs, neu);
    expect(r.pinned.map((id) => neu.all[id].name)).toEqual(["B"]);
    expect(resolvePins(r.pinned, r.refs, neu)).toEqual(r);
  });
  it("lässt einen verschwundenen Platz weg, statt einen fremden zu nehmen", () => {
    const first = resolvePins([1], [], alt);
    expect(resolvePins(first.pinned, first.refs, index([[0, 5600000, 1300000, "A"], [0, 5500000, 1300000, "X"]])).pinned).toEqual([]);
  });
});
