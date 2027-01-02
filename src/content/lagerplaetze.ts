/**
 * Offizielle Lagerplätze rund um den Fegen (Fegen Outdoor), von Hand geprüft am 2.1.2027.
 * Quellen: Naturkartan der Länsstyrelsen (Lage), ifiske.se und fegenoutdoor.se (Regeln, Gebühr).
 */
export interface Lagerplatz {
  name: string;
  lat: number;
  lon: number;
  /** Gibt es dort auch ein Vindskydd? */
  hut?: boolean;
  /** Betreiber nennt nur den Wasserweg, Karten zeigen aber einen Weg: wählbar mit Hinweis, nie automatisch geplant */
  boat?: boolean;
  desc?: string;
  web: string;
}

const NK = "https://www.naturkartan.se/en/";
const FO = "https://www.fegenoutdoor.se/karta/";

export const FEGEN_TICKET = "https://www.fegenoutdoor.se/kop-lagerplatsbiljett-i-fegen";
export const FEGEN_FEE = "80 SEK je Person und 24 Stunden (1.4.–31.10.), Kinder bis 13 Jahre frei";

export const LAGERPLAETZE: Lagerplatz[] = [
  { name: "Lägerplats Ramsäng", lat: 57.1328, lon: 13.0759, hut: true, boat: true, web: NK + "hallands-lan/lagerplats-ramsang" },
  { name: "Lägerplats Grävlingabacken", lat: 57.16104, lon: 13.1332, hut: true, desc: "Laut Betreiber gut mit Auto, Kanu und zu Fuß erreichbar.", web: FO + "vindskydd-gravlingbacken" },
  { name: "Lägerplats Gravön", lat: 57.1806, lon: 13.13901, hut: true, web: NK + "jonkopings-lan/lagerplats-gravon" },
  { name: "Lägerplats Backa Södra", lat: 57.19922, lon: 13.14944, hut: true, web: NK + "vastra-gotalands-lan/lagerplats-backa-sodra" },
  { name: "Lägerplats Backa Norra", lat: 57.20224, lon: 13.14856, hut: true, web: NK + "vastra-gotalands-lan/lagerplats-backa-norra" },
  // Lage aus OpenStreetMap, die Naturkartan nennt keine Koordinaten
  { name: "Lägerplats Boberg", lat: 57.23327, lon: 13.20461, hut: true, desc: "Am einfachsten zu Fuß über den Gislavedsleden oder übers Wasser.", web: FO + "vindskyddlagerplats-boberg" },
  { name: "Lägerplats Götshult", lat: 57.18778, lon: 13.07654, hut: true, web: NK + "vastra-gotalands-lan/lagerplats-gotshult" },
  { name: "Lägerplats Bökenäs", lat: 57.19826, lon: 13.0659, hut: true, desc: "Kleiner Sandstrand am Kalvsjön.", web: NK + "vastra-gotalands-lan/lagerplats-bokenas" },
  { name: "Lägerplats Lommaholmen", lat: 57.21168, lon: 13.06826, web: NK + "vastra-gotalands-lan/lommaholmen" },
  { name: "Lägerplats Karsbo", lat: 57.28621, lon: 13.06487, hut: true, web: NK + "vastra-gotalands-lan/lagerplats-karsbo" },
  { name: "Lägerplats Boda", lat: 57.1973, lon: 12.97568, hut: true, web: NK + "vastra-gotalands-lan/boda-b10726d6-ca6e-4747-b34a-7c140239dce5" },
  { name: "Lägerplats Skåpanäs", lat: 57.18908, lon: 12.96906, web: NK + "vastra-gotalands-lan/lagerplats-skapanas" },
  { name: "Lägerplats Mårdaklev", lat: 57.24623, lon: 12.98149, web: NK + "vastra-gotalands-lan/lagerplats-mardaklev" },
  { name: "Lägerplats Östra Frölunda", lat: 57.33432, lon: 13.03591, hut: true, web: NK + "vastra-gotalands-lan/lagerplats-ostra-frolunda" },
];

/** Umgebung des Naturreservats Fegen (W, S, O, N); ob ein Punkt wirklich im Reservat liegt, sagt die Eignungskarte. */
export const FEGEN_BBOX: [number, number, number, number] = [13.0, 57.09, 13.24, 57.27];
