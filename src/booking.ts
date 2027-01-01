/**
 * Buchung und Kontakt für Campingplätze und Unterkünfte: Webseite, Telefon, E-Mail, Online-Buchung
 * aus OpenStreetMap, ergänzt um von Hand geprüfte Angaben für Plätze auf der geplanten Route.
 */
import type { Poi } from "./pois";

export interface Contact {
  web?: string;
  tel?: string;
  em?: string;
  book?: string;
  /** Quelle der ergänzten Angaben (leer = nur OpenStreetMap) */
  src?: string;
}

/** Kategorien, bei denen man anruft oder bucht. */
export const BOOKABLE = new Set(["camping", "stf", "hostel", "huette", "lager"]);

/**
 * Von Hand ergänzte Kontaktdaten (Stand 2027-01, Quelle camping.se), wenn OpenStreetMap nichts hat.
 * Zuordnung: Name enthält `key` und Lage höchstens 1 km entfernt.
 */
export const CURATED: { key: string; lat: number; lon: number; c: Contact }[] = [
  { key: "hanatorp", lat: 57.474, lon: 12.70415, c: { web: "https://www.hanatorp.se/", tel: "+46 70 380 70 48", src: "camping.se" } },
  {
    key: "borstahus", lat: 55.90617, lon: 12.80895,
    c: { web: "https://borstahusen.se/", tel: "+46 418 108 37", book: "https://camping.se/en/camping/2812/Motesplats-Borstahusen", src: "camping.se" },
  },
];

const near = (p: Poi, lat: number, lon: number) =>
  Math.abs(p.lat - lat) < 0.009 && Math.abs(p.lon - lon) < 0.016;

/** OSM-Angaben haben Vorrang, fehlende Felder kommen aus der Liste oben. */
export function contactOf(p: Poi): Contact {
  const x = p.x ?? {};
  const c: Contact = { web: x.web, tel: x.tel, em: x.em, book: x.book };
  const name = (p.name || "").toLowerCase();
  const cur = CURATED.find((k) => name.includes(k.key) && near(p, k.lat, k.lon));
  if (cur) {
    let used = false;
    for (const f of ["web", "tel", "em", "book"] as const) {
      if (!c[f] && cur.c[f]) {
        c[f] = cur.c[f];
        used = true;
      }
    }
    if (used) c.src = cur.c.src;
  }
  return c;
}

/** Webadresse mit Schema (OSM hat manchmal nur „www.…“); nur http(s) wird verlinkt. */
export function safeUrl(u: string | undefined): string | null {
  if (!u) return null;
  const s = u.trim().split(/[;\s]/)[0];
  const full = /^https?:\/\//i.test(s) ? s : /^[\w-]+(\.[\w-]+)+/.test(s) ? `https://${s}` : "";
  try {
    const url = new URL(full);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Telefonnummer für tel: (nur Ziffern und +), erste von mehreren. */
export function telHref(t: string | undefined): string | null {
  if (!t) return null;
  const n = t.split(/[;,/]/)[0].replace(/[^\d+]/g, "");
  return n.length >= 6 ? `tel:${n}` : null;
}

export function mailHref(e: string | undefined): string | null {
  if (!e) return null;
  const m = e.split(/[;,\s]/)[0];
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(m) ? `mailto:${m}` : null;
}

/** Websuche, wenn nichts eingetragen ist. */
export function searchHref(p: Poi, placeHint = ""): string {
  const q = [p.name || "camping", placeHint, "Sverige", "boka"].filter(Boolean).join(" ");
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`;
}

export const hasContact = (c: Contact) => !!(safeUrl(c.web) || telHref(c.tel) || mailHref(c.em) || safeUrl(c.book));

type Esc = (s: unknown) => string;

/** Block mit Schaltflächen für das Detailblatt. */
export function contactHtml(p: Poi, esc: Esc): string {
  if (!BOOKABLE.has(p.cat)) return "";
  const c = contactOf(p);
  const web = safeUrl(c.web), book = safeUrl(c.book), tel = telHref(c.tel), mail = mailHref(c.em);
  const btn = (href: string, label: string, primary = false) =>
    `<a class="btn small${primary ? "" : " secondary"}" href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  const btns = [
    book ? btn(book, "📅 Online buchen", true) : "",
    web ? btn(web, "🌐 Webseite", !book) : "",
    tel ? btn(tel, `📞 ${esc(c.tel!.split(/[;,/]/)[0].trim())}`) : "",
    mail ? btn(mail, "✉️ E-Mail") : "",
  ].filter(Boolean);
  const src = c.src ? `<p class="muted" style="font-size:12px">Kontakt ergänzt aus ${esc(c.src)} (nicht in OpenStreetMap).</p>` : "";
  if (!btns.length)
    return `<div class="card" style="margin:8px 0"><b>Buchen &amp; Kontakt</b>
      <p class="muted">Keine Webseite oder Telefonnummer in OpenStreetMap eingetragen.</p>
      <div class="row">${btn(searchHref(p), "🔎 Im Netz suchen")}</div></div>`;
  return `<div class="card" style="margin:8px 0"><b>Buchen &amp; Kontakt</b>
    <div class="row" style="flex-wrap:wrap;gap:6px;margin-top:6px">${btns.join("")}</div>${src}</div>`;
}

/** Kurze Links für Tageskarte und Listen (Webseite/Telefon oder Suche). */
export function contactInline(p: Poi, esc: Esc): string {
  if (!BOOKABLE.has(p.cat)) return "";
  const c = contactOf(p);
  const web = safeUrl(c.book) ?? safeUrl(c.web), tel = telHref(c.tel);
  const a = (href: string, label: string) => `<a href="${esc(href)}" target="_blank" rel="noopener">${label}</a>`;
  const parts = [web ? a(web, "🌐 Webseite") : "", tel ? a(tel, "📞 Anrufen") : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : a(searchHref(p), "🔎 Kontakt suchen");
}
