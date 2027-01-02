#!/usr/bin/env python3
"""Lädt unabhängige Vergleichsdaten für Vindskydd und Zeltplätze (ohne Anmeldung, offene Lizenzen).

Quellen:
  * Naturvårdsverket "Leder och friluftsanordningar" (CC0): Anordnungen in Naturreservaten
    und Nationalparks, u.a. Typ "Vindskydd" und "Tältplats". WFS, Ausgabe GeoJSON in WGS84.
  * Offene Geodaten von Kommunen auf ArcGIS Hub (Suche nach "vindskydd" und "tältplats").

Ausgabe: refs.json = [{"lat":..,"lon":..,"src":"nv"|"kom","kind":"vindskydd"|"zelt","name":..,"org":..}, ...]
Fehler einzelner Quellen brechen nicht ab (Datenpaket soll trotzdem entstehen).

Aufruf: fetch_refs.py <ausgabe.json>
"""
import json
import re
import sys
import urllib.parse
import urllib.request

UA = {"User-Agent": "schweden-radtour-app-datapipeline/1.0 (github.com/kuchenkabel/schweden-radtour-app)"}
NV_WFS = "https://geodata.naturvardsverket.se/anordningar_friluftsliv/wfs"
HUB = "https://hub.arcgis.com/api/v3/datasets"
SWEDEN = (10.5, 55.0, 24.5, 69.5)


def get(url, timeout=45):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def in_sweden(lon, lat):
    if not (SWEDEN[0] <= lon <= SWEDEN[2] and SWEDEN[1] <= lat <= SWEDEN[3]):
        return False
    if lat < 65.5 and lon > 21.6:  # finnische Westküste
        return False
    if 59.7 <= lat <= 60.6 and lon > 19.3:  # Åland
        return False
    return True


def point_of(geom):
    if not geom:
        return None
    t, c = geom.get("type"), geom.get("coordinates")
    if t == "Point":
        return c[0], c[1]
    if t == "MultiPoint" and c:
        return c[0][0], c[0][1]
    return None


ZELT_WORDS = ("tältplats", "taltplats", "tältområde", "lägerplats", "lagerplats", "naturcamping")


def kind_of(props):
    """'vindskydd', 'zelt' (offizieller Zeltplatz) oder None, nach den Texten der Attribute."""
    texts = [v.lower() for v in props.values() if isinstance(v, str)]
    if any("vindskydd" in t for t in texts):
        return "vindskydd"
    if any(w in t for t in texts for w in ZELT_WORDS):
        return "zelt"
    return None


def is_vindskydd(props):
    return kind_of(props) == "vindskydd"


def log_types(features):
    """Häufigste Werte der Typ-Felder ins Log (zum Nachsehen, welche Anordnungsarten es gibt)."""
    from collections import Counter
    c = Counter()
    for f in features:
        for k, v in (f.get("properties") or {}).items():
            if isinstance(v, str) and "typ" in k.lower():
                c[f"{k}={v}"] += 1
    for kv, n in c.most_common(60):
        print(f"    {n:6d}  {kv}", file=sys.stderr)


def name_of(props):
    for k in ("NAMN", "Namn", "namn", "NAME", "name", "BENAMNING", "Benamning"):
        if props.get(k):
            return str(props[k])[:80]
    return ""


def fetch_nv():
    caps = get(f"{NV_WFS}?service=WFS&request=GetCapabilities&version=2.0.0").decode("utf-8", "replace")
    names = re.findall(r"<(?:wfs:)?Name>([^<]+)</(?:wfs:)?Name>", caps)
    layer = next((n for n in names if "ANORDNING" in n.upper()), None)
    if not layer:
        raise RuntimeError(f"keine Anordnungs-Ebene gefunden: {names}")
    print(f"NV-Ebene: {layer}", file=sys.stderr)
    # Ausgabeformate aus den Capabilities (GetFeature -> outputFormat)
    gf = caps[caps.find('name="GetFeature"'):]
    fmt_block = gf[gf.find('name="outputFormat"'):]
    fmt_block = fmt_block[:fmt_block.find("</ows:Parameter>")]
    formats = re.findall(r"<ows:Value>([^<]+)</ows:Value>", fmt_block)
    print(f"  NV-Formate: {formats}", file=sys.stderr)
    tries = [f for f in formats if "json" in f.lower()] + [
        "application/json", "application/geo+json", "application/json; subtype=geojson", "geojson", "json"]
    fc, errors = None, []
    for fmt in dict.fromkeys(tries):
        q = urllib.parse.urlencode({
            "service": "WFS", "version": "2.0.0", "request": "GetFeature", "typeNames": layer,
            "outputFormat": fmt, "srsName": "EPSG:4326",
        })
        body = get(f"{NV_WFS}?{q}", timeout=300)
        try:
            fc = json.loads(body)
            break
        except ValueError:
            errors.append(f"{fmt}: " + body[:200].decode("utf-8", "replace").replace("\n", " "))
    if fc is None:
        raise RuntimeError("WFS-Antwort ist kein GeoJSON: " + " | ".join(errors))
    out = []
    log_types(fc.get("features") or [])
    for f in fc.get("features") or []:
        p = f.get("properties") or {}
        pt = point_of(f.get("geometry"))
        kind = kind_of(p)
        # Zeltplatz nur nach der Objektart: Texte erwähnen Zeltplätze auch auf Tafeln und an Feuerstellen
        if kind == "zelt" and "tältplats" not in (str(p.get("Typ")).lower(), str(p.get("Undertyp")).lower()):
            continue
        if not pt or not kind:
            continue
        lon, lat = pt
        if not in_sweden(lon, lat):  # Achsen vertauscht?
            lon, lat = lat, lon
        if in_sweden(lon, lat):
            out.append({"lat": lat, "lon": lon, "src": "nv", "kind": kind, "name": name_of(p), "org": "Naturvårdsverket"})
    print(f"  NV: {len(fc.get('features') or [])} Anordnungen insgesamt", file=sys.stderr)
    return out


def fetch_hub():
    out, seen = [], set()
    for word, kind in (("vindskydd", "vindskydd"), ("tältplats", "zelt")):
        out += fetch_hub_word(word, kind, seen)
    return out


def fetch_hub_word(word, kind, seen):
    out = []
    q = urllib.parse.urlencode({"q": word, "page[size]": 100})
    res = json.loads(get(f"{HUB}?{q}"))
    for d in res.get("data", []):
        a = d.get("attributes", {})
        url = a.get("url") or ""
        if "FeatureServer" not in url and "MapServer" not in url:
            continue
        if word not in (a.get("name") or "").lower() or url in seen:
            continue
        seen.add(url)
        org = a.get("organization") or ""
        owner = (a.get("owner") or "").lower()
        # nur Daten von Behörden (ArcGIS-Organisation oder Kommun-Konto), keine Privatkonten
        if not org and not any(w in owner for w in ("kommun", "gis", ".se", "lansstyrelse", "region")):
            continue
        org = org or a.get("owner")
        try:
            qs = urllib.parse.urlencode({"where": "1=1", "outFields": "*", "outSR": 4326, "f": "geojson"})
            fc = json.loads(get(f"{url.rstrip('/')}/query?{qs}"))
        except Exception as e:  # noqa: BLE001
            print(f"  Kommune {org}: {e}", file=sys.stderr)
            continue
        n = 0
        for f in fc.get("features") or []:
            pt = point_of(f.get("geometry"))
            if pt and in_sweden(*pt):
                out.append({"lat": pt[1], "lon": pt[0], "src": "kom", "kind": kind, "name": name_of(f.get("properties") or {}), "org": org})
                n += 1
        print(f"  Kommune {org}: {n}", file=sys.stderr)
    return out


def main(dst):
    refs = []
    for label, fn in (("Naturvårdsverket", fetch_nv), ("Kommunen (ArcGIS Hub)", fetch_hub)):
        try:
            got = fn()
            nz = sum(1 for r in got if r.get("kind") == "zelt")
            print(f"{label}: {len(got) - nz} Vindskydd, {nz} Zeltplätze", file=sys.stderr)
            refs += got
        except Exception as e:  # noqa: BLE001
            print(f"WARNUNG {label} nicht geladen: {e}", file=sys.stderr)
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(refs, f, ensure_ascii=False)


if __name__ == "__main__":
    main(sys.argv[1])
