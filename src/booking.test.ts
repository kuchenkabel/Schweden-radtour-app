import { describe, expect, it } from "vitest";
import { contactHtml, contactInline, contactOf, mailHref, safeUrl, telHref } from "./booking";
import type { Poi } from "./pois";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const poi = (cat: Poi["cat"], name: string, x: Record<string, string> = {}, lat = 56, lon = 13): Poi => ({ id: 1, cat, lat, lon, name, x });

describe("Buchen & Kontakt", () => {
  it("Adressen werden bereinigt, nur http(s) wird verlinkt", () => {
    expect(safeUrl("www.example.se")).toBe("https://www.example.se/");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("https://a.se; https://b.se")).toBe("https://a.se/");
    expect(telHref("+46 418-108 37; 0702")).toBe("tel:+4641810837");
    expect(mailHref("info@camping.se")).toBe("mailto:info@camping.se");
    expect(mailHref("kein")).toBeNull();
  });
  it("Campingplatz mit Webseite und Telefon zeigt Schaltflächen", () => {
    const h = contactHtml(poi("camping", "X", { web: "https://x.se", tel: "+46 1 23 45 67", book: "https://x.se/boka" }), esc);
    expect(h).toContain("Online buchen");
    expect(h).toContain("tel:+461234567");
  });
  it("ohne Angaben: Websuche", () => {
    expect(contactHtml(poi("camping", "Olles camping"), esc)).toContain("google.com/search");
    expect(contactInline(poi("camping", "Olles camping"), esc)).toContain("Kontakt suchen");
  });
  it("Handverlesene Ergänzung nur bei passendem Namen und Ort", () => {
    expect(contactOf(poi("camping", "Hanatorps Camping", {}, 57.474, 12.704)).web).toBe("https://www.hanatorp.se/");
    expect(contactOf(poi("camping", "Hanatorps Camping", {}, 56, 13)).web).toBeUndefined();
    expect(contactOf(poi("camping", "Hanatorps Camping", { web: "https://osm.se" }, 57.474, 12.704)).web).toBe("https://osm.se");
  });
  it("Kein Block für Zeltplatz-Kandidaten", () => {
    expect(contactHtml(poi("zeltplatz", ""), esc)).toBe("");
  });
});
