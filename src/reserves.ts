/**
 * Übernachtungsregeln der Schutzgebiete (Naturreservat, Nationalpark, Natura-Vårdsområde, Kulturreservat,
 * Tierschutzgebiete) zwischen Trelleborg und Höhe Göteborg. Gelesen aus den Beschlüssen von Naturvårdsverket,
 * siehe scripts/reserve_rules.py und data/reservat-regeln.json. Die Datei liegt im App-Paket (public/data).
 */
import type { Poi } from "./pois";

export type Rule = "verboten" | "lager" | "kurz" | "frei" | "unklar";

export interface Reserve {
  id: string;
  name: string;
  typ: string;
  rule: Rule;
  /** Höchstzahl Nächte (bei "kurz", teils auch bei "lager") */
  n?: number;
  note?: string;
  /** "hand" = von Hand am Beschluss geprüft, "auto" = automatisch gelesen, "typ" = aus dem Gebietstyp */
  check: string;
  /** Beschluss (PDF bei Naturvårdsverket) */
  url?: string;
  /** Originaltext der Vorschrift */
  quote?: string;
  bbox: [number, number, number, number];
  rings: number[][];
}

interface File { v: number; stand?: string; gebiete: (Omit<Reserve, "rings"> & { rings: number[][] })[] }

/** Abdeckung der Datei (W, S, O, N); außerhalb gilt die allgemeine Schutzgebietswarnung. */
export const COVER: [number, number, number, number] = [12.0, 55.3, 14.4, 57.9];

let areas: Reserve[] | null = null;
let loading: Promise<Reserve[]> | null = null;

/** Ringe zurück in absolute Koordinaten (Grad * 1e5). */
function decode(flat: number[]): number[] {
  const out = new Array<number>(flat.length);
  let x = 0, y = 0;
  for (let i = 0; i < flat.length; i += 2) {
    x = i ? x + flat[i] : flat[i];
    y = i ? y + flat[i + 1] : flat[i + 1];
    out[i] = x; out[i + 1] = y;
  }
  return out;
}

export function setReserves(f: File): Reserve[] {
  areas = f.gebiete.map((g) => ({ ...g, rings: g.rings.map(decode) }));
  return areas;
}

export function loadReserves(url = "data/schutzgebiete.json"): Promise<Reserve[]> {
  if (areas) return Promise.resolve(areas);
  loading ??= fetch(url).then((r) => {
    if (!r.ok) throw new Error(`Schutzgebiete: HTTP ${r.status}`);
    return r.json();
  }).then((f: File) => setReserves(f)).catch((e) => { loading = null; throw e; });
  return loading;
}

export const reservesLoaded = () => areas !== null;

/** Gerade-Ungerade-Regel über alle Ringe (Löcher inklusive). */
function inside(r: Reserve, x: number, y: number): boolean {
  let c = false;
  for (const ring of r.rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
  }
  return c;
}

/** Alle Gebiete, in denen der Punkt liegt (leer, solange die Datei nicht geladen ist). */
export function reservesAt(lon: number, lat: number): Reserve[] {
  if (!areas) return [];
  const x = Math.round(lon * 1e5), y = Math.round(lat * 1e5);
  return areas.filter((r) => lon >= r.bbox[0] && lon <= r.bbox[2] && lat >= r.bbox[1] && lat <= r.bbox[3] && inside(r, x, y));
}

export const covered = (lon: number, lat: number) => lon >= COVER[0] && lon <= COVER[2] && lat >= COVER[1] && lat <= COVER[3];

/** Plätze ohne Betreiber, für die Schutzgebietsregeln gelten. */
export const needsReserveCheck = (p: Poi) => p.cat === "vindskydd" || p.cat === "zeltplatz" || p.cat === "lager";

/** Vom Betreiber/Behörde ausgewiesener Platz: geprüfter Lagerplatz oder Anlage laut Naturvårdsverket/Kommune. */
export const isDesignated = (p: Poi) => !!p.x.off || ((p.cat === "vindskydd" || p.cat === "lager") && !!(p.x.ver || p.x.neu));

export interface Verdict {
  /** ok = erlaubt, warn = erlaubt mit Hinweis / ungeklärt, forbidden = hier nicht übernachten */
  level: "ok" | "warn" | "forbidden";
  text: string;
  area?: Reserve;
}

const ORDER = { forbidden: 2, warn: 1, ok: 0 } as const;
const nights = (n?: number) => (n ? ` höchstens ${n} ${n === 1 ? "Nacht" : "Nächte"}` : "");
const kind = (r: Reserve) => (r.typ === "Naturreservat" ? "Naturreservat" : r.typ);

function one(p: Poi, r: Reserve): Verdict {
  const where = `${kind(r)} ${r.name}`;
  const extra = r.note ? ` (${r.note})` : "";
  switch (r.rule) {
    case "verboten":
      if (p.x.off) return { level: "warn", area: r, text: `${where}: Zelten ist laut Beschluss verboten, der Platz ist aber offiziell ausgewiesen. Vor Ort Schilder beachten.` };
      // Das Verbot gilt dem Zelt: im Vindskydd selbst schlafen ist erlaubt (Länsstyrelsen baut sie dafür, z. B. Skärbäck)
      if (p.cat === "vindskydd")
        return { level: "warn", area: r, text: `${where}: Zelt aufstellen verboten${extra}. Schlafen nur im Vindskydd selbst${isDesignated(p) ? "" : "; Platz nicht als offiziell bestätigt"}.` };
      return { level: "forbidden", area: r, text: `${where}: Übernachten im Zelt verboten${extra}. Bitte einen anderen Platz wählen.` };
    case "lager":
      if (isDesignated(p)) return { level: "ok", area: r, text: `${where}: Übernachten nur auf ausgewiesenen Plätzen, dieser ist offiziell${nights(r.n) ? ", " + nights(r.n).trim() : ""}.` };
      if (p.cat === "zeltplatz") return { level: "forbidden", area: r, text: `${where}: Übernachten nur auf ausgewiesenen Plätzen${extra}. Bitte einen anderen Platz wählen.` };
      return { level: "warn", area: r, text: `${where}: Übernachten nur auf ausgewiesenen Plätzen${extra}. Dieser Platz ist nicht als offiziell bestätigt, vor Ort Schilder prüfen.` };
    case "kurz":
      return { level: "ok", area: r, text: `${where}: Zelten erlaubt,${nights(r.n)} am selben Ort${extra}.` };
    case "frei":
      return { level: "ok", area: r, text: `${where}: keine Zeltregel, es gilt das Allemansrätt${extra}.` };
    default:
      return { level: "warn", area: r, text: `${where}: Regeln nicht lesbar, vor Ort Schilder beachten${extra}.` };
  }
}

/**
 * Was gilt für eine Übernachtung an diesem Platz? Strengstes Gebiet gewinnt. null: kein Gebiet bekannt
 * (außerhalb der Abdeckung oder Datei noch nicht geladen).
 */
export function sleepVerdict(p: Poi): Verdict | null {
  if (!needsReserveCheck(p)) return null;
  const hits = reservesAt(p.lon, p.lat).map((r) => one(p, r));
  if (!hits.length) return null;
  return hits.sort((a, b) => ORDER[b.level] - ORDER[a.level])[0];
}

/** Darf die Planung den Platz nicht als Schlafplatz nehmen? */
export const forbiddenHere = (p: Poi) => sleepVerdict(p)?.level === "forbidden";

/** Nicht automatisch einplanen: verboten oder im Gebiet "nur ausgewiesene Plätze" ohne Bestätigung. */
export function avoidAuto(p: Poi): boolean {
  const v = sleepVerdict(p);
  if (!v) return false;
  if (v.level === "forbidden") return true;
  // Nur bestätigte Vindskydd automatisch einplanen, wo Zelten verboten oder nur auf Lagerplätzen erlaubt ist
  return v.level === "warn" && (v.area?.rule === "lager" || v.area?.rule === "verboten") && !isDesignated(p);
}
