#!/usr/bin/env python3
"""Schutzgebiete mit Übernachtungsregeln für die App (public/data/schutzgebiete.json).

Eingabe: data/reservat-regeln.json (je Gebiet die Regel aus den Beschlüssen, siehe scripts/reserve_rules.py)
und die Flächen aus dem WFS des Naturvårdsregistret (Naturvårdsverket, CC0).

Ausgabe: {"v":1,"stand":..,"gebiete":[{"id","name","typ","rule","n"?,"note"?,"check","url"?,"quote"?,
          "bbox":[w,s,e,n],"rings":[[x0,y0,dx,dy,...],...]}]}
Koordinaten als ganze Zahlen (Grad * 1e5), ab dem zweiten Punkt als Differenz zum vorigen.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import fetch_protected as fp  # noqa: E402

from shapely.geometry import shape, mapping  # noqa: E402

BASE = "https://geodata.naturvardsverket.se/naturvardsregistret/wfs"
# Korridor Trelleborg bis Höhe Göteborg (W, S, O, N), in Kacheln abgefragt (Server liefert höchstens 2000 Flächen)
BBOX = (12.0, 55.3, 14.4, 57.9)
STEP = (0.6, 0.65)
TOL = 0.0002  # Vereinfachung, ca. 15 m


def fetch_areas():
    layer, fmts = fp.capabilities(BASE, "SkyddadeOmraden")
    out = {}
    w = BBOX[0]
    while w < BBOX[2]:
        s = BBOX[1]
        while s < BBOX[3]:
            part, _ = fp.fetch_paged(BASE, layer, fmts, fp.bbox_param("latlon", w, s, w + STEP[0], s + STEP[1]))
            for f in part:
                out.setdefault(f["properties"]["NVRID"], []).append(f)
            s += STEP[1]
        w += STEP[0]
    return out


def encode(ring):
    flat, px, py = [], 0, 0
    for i, (x, y) in enumerate(ring):
        ix, iy = round(x * 1e5), round(y * 1e5)
        flat += [ix, iy] if i == 0 else [ix - px, iy - py]
        px, py = ix, iy
    return flat


def main(rules_path, dst):
    rules = json.load(open(rules_path, encoding="utf-8"))
    feats = fetch_areas()
    out, missing = [], []
    for nid, r in sorted(rules["gebiete"].items()):
        fs = feats.get(nid)
        if not fs:
            missing.append(nid)
            continue
        geom = shape(fs[0]["geometry"])
        for f in fs[1:]:
            geom = geom.union(shape(f["geometry"]))
        g = geom.simplify(TOL, preserve_topology=True)
        polys = [g] if g.geom_type == "Polygon" else list(getattr(g, "geoms", []))
        rings = []
        for p in polys:
            if p.geom_type != "Polygon" or p.is_empty:
                continue
            rings.append(encode(list(p.exterior.coords)))
            rings += [encode(list(h.coords)) for h in p.interiors]
        if not rings:
            missing.append(nid)
            continue
        e = {"id": nid, **{k: r[k] for k in ("name", "typ", "rule", "n", "note", "check", "url", "quote") if r.get(k)}}
        e["bbox"] = [round(v, 5) for v in geom.bounds]
        e["rings"] = rings
        out.append(e)
    if missing:
        print(f"ohne Fläche: {len(missing)} Gebiete ({', '.join(missing[:10])})", file=sys.stderr)
    with open(dst, "w", encoding="utf-8") as f:
        json.dump({"v": 1, "stand": rules.get("stand"), "quelle": rules.get("quelle"), "gebiete": out}, f,
                  ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} Gebiete -> {dst}", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "data/reservat-regeln.json",
         sys.argv[2] if len(sys.argv) > 2 else "public/data/schutzgebiete.json")
