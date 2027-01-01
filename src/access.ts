/**
 * Zufahrt: fahrbarer Weg von der Route zum Schlafplatz (BRouter) statt Luftlinie.
 * Liefert Abzweig, Strecke, Fußweg am Ende und den Track einer Etappe samt Zufahrt für das Navi.
 */
import { bearingDeg, cumulativeKm, haversineKm, indexAtKm, pointAtKm, projectOnLine, type LonLat } from "./geo";
import type { Poi } from "./pois";
import type { Stage } from "./stages";

export interface Access {
  /** false: Der Router findet keinen Weg dorthin */
  ok: boolean;
  /** Routen-km, an dem man die Route verlässt */
  leaveKm: number;
  /** Fahrstrecke ab Abzweig in km */
  km: number;
  /** Rest vom Ende des Weges bis zum Platz in m (Luftlinie, zu Fuß) */
  walkM: number;
  /** Zufahrt ab Abzweig bis Wegende */
  line: LonLat[];
}

/** So nah an der Route gilt die Zufahrt noch als „auf der Route“. */
const ON_ROUTE_KM = 0.025;
/** Ein Zeltplatz-Kandidat mit längerer Zufahrt oder längerem Fußweg wird nicht eingeplant. */
export const MAX_ACCESS_KM = 1.5;
export const MAX_WALK_M = 300;

/** Kürzt die geroutete Strecke auf den Teil nach dem letzten Kontakt mit der Route. */
export function trimAccess(routed: LonLat[], spot: LonLat, line: LonLat[], cum: number[], nearKm: number): Access {
  const from = indexAtKm(cum, Math.max(0, nearKm - 6)), to = Math.min(line.length - 1, indexAtKm(cum, nearKm + 6) + 1);
  const lo = Math.max(0, from - 1);
  let last = 0, leaveKm = nearKm;
  routed.forEach((p, i) => {
    const pr = projectOnLine(p, line, cum, lo, to);
    if (pr.offKm <= ON_ROUTE_KM) { last = i; leaveKm = pr.alongKm; }
  });
  const acc = routed.slice(last);
  // Router startet etwas neben der Route (z. B. Radweg daneben): Anschluss ergänzen
  if (projectOnLine(acc[0], line, cum, lo, to).offKm > ON_ROUTE_KM) acc.unshift(pointAtKm(line, cum, nearKm));
  const c = cumulativeKm(acc);
  return { ok: true, leaveKm, km: c[c.length - 1] ?? 0, walkM: Math.round(haversineKm(acc[acc.length - 1], spot) * 1000), line: acc };
}

/** Meldung des Routers, dass das Ziel nicht erreichbar ist (im Gegensatz zu Netzfehler oder Sperre). */
export const isUnreachable = (msg: string) => /not mapped|island|no track/i.test(msg);

/** Wildplatz ohne brauchbare Zufahrt: nicht automatisch einplanen. */
export const badAccess = (p: Poi, a: Access) =>
  p.cat === "zeltplatz" && (!a.ok || a.km > MAX_ACCESS_KM || a.walkM > MAX_WALK_M);

const COMPASS = ["Norden", "Nordosten", "Osten", "Südosten", "Süden", "Südwesten", "Westen", "Nordwesten"];
export const compassName = (deg: number) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

/** Abbiegerichtung aus Fahrtrichtung und neuer Richtung. */
export function turnText(before: number, after: number): string {
  const d = ((after - before + 540) % 360) - 180;
  if (Math.abs(d) < 25) return "geradeaus weiter";
  if (Math.abs(d) > 155) return "umkehren";
  return d > 0 ? "rechts ab" : "links ab";
}

const meters = (m: number) => (m >= 1000 ? `${(m / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);

/** Kurze Anleitung ab Route; `fromKm` = Etappenstart, damit die km zum Tacho passen. */
export function accessText(a: Access, spot: LonLat, line: LonLat[], cum: number[], fromKm: number): string {
  if (!a.ok) return "Kein fahrbarer Weg zum Platz gefunden";
  const t = pointAtKm(line, cum, a.leaveKm);
  const head = bearingDeg(pointAtKm(line, cum, Math.max(0, a.leaveKm - 0.05)), t);
  const at = `bei km ${Math.max(0, a.leaveKm - fromKm).toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 })}`;
  const parts: string[] = [];
  if (a.km >= 0.03) {
    const c = cumulativeKm(a.line);
    parts.push(`${at} ${turnText(head, bearingDeg(t, pointAtKm(a.line, c, Math.min(0.06, a.km))))}, ${meters(a.km * 1000)} fahren`);
  } else parts.push(`${at} anhalten, der Platz liegt direkt an der Route`);
  if (a.walkM >= 20) parts.push(`letzte ${meters(a.walkM)} zu Fuß nach ${compassName(bearingDeg(a.line[a.line.length - 1], spot))}`);
  return parts.join(", dann ");
}

/** Track einer Etappe: vom letzten Schlafplatz zurück zur Route, Route, Zufahrt zum neuen Schlafplatz. */
export function stageTrack(line: LonLat[], cum: number[], s: Stage, prev: { end: Poi; acc?: Access } | null, acc?: Access): LonLat[] {
  const from = prev?.acc?.ok ? prev.acc.leaveKm : s.fromKm;
  const to = acc?.ok ? acc.leaveKm : s.toKm;
  const out: LonLat[] = [];
  if (prev) {
    out.push([prev.end.lon, prev.end.lat]);
    if (prev.acc?.ok) out.push(...[...prev.acc.line].reverse());
  }
  if (to > from) {
    out.push(pointAtKm(line, cum, from));
    for (let i = 0; i < line.length; i++) if (cum[i] > from && cum[i] < to) out.push(line[i]);
    out.push(to >= cum[cum.length - 1] ? line[line.length - 1] : pointAtKm(line, cum, to));
  }
  if (acc?.ok) out.push(...acc.line);
  if (s.end) out.push([s.end.lon, s.end.lat]);
  return out;
}
