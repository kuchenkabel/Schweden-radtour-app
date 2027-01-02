#!/usr/bin/env python3
"""Übernachtungsregeln der Schutzgebiete aus den Beschlüssen von Naturvårdsverket lesen.

Schritte (jeder mehrfach ausführbar, Zwischenstände im Arbeitsordner):
  python3 scripts/reserve_rules.py WORK docs      # Gebiete im Korridor + Liste der Beschluss-PDFs
  python3 scripts/reserve_rules.py WORK download  # PDFs laden (Korridor bis Göteborg: ca. 1300 Dateien, 4 GB)
  python3 scripts/reserve_rules.py WORK text      # pdftotext, alte Scans per tesseract (Sprache swe)
  python3 scripts/reserve_rules.py WORK rules     # Regeln erkennen -> data/reservat-regeln.json

Einträge mit "check": "hand" in data/reservat-regeln.json sind von Hand nachgeprüft und bleiben beim
Neuerkennen erhalten. Regeln: verboten, lager (nur auf ausgewiesenen Plätzen), kurz (höchstens n Nächte),
frei (Allemansrätt), unklar (kein lesbarer Beschluss).
Braucht: pdftotext, pdftoppm, tesseract mit swe, shapely (für den Korridor).
"""
import concurrent.futures as cf
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
import build_reserves  # noqa: E402

REST = "https://geodata.naturvardsverket.se/naturvardsregistret/rest/v3"
TYPES = ("Naturreservat", "Nationalpark", "Naturvårdsområde", "Kulturreservat", "Djur- och växtskyddsområde")
RULES = os.path.join(os.path.dirname(__file__), "..", "data", "reservat-regeln.json")


def get_json(url):
    for k in range(4):
        try:
            return json.load(urllib.request.urlopen(url, timeout=60))
        except Exception:
            time.sleep(3 * (k + 1))
    raise RuntimeError(url)


def step_docs(w):
    areas = {}
    for nid, fs in build_reserves.fetch_areas().items():
        p = fs[0]["properties"]
        if p["SKYDDSTYP"] in TYPES:
            areas[nid] = {k: p.get(k) for k in ("NAMN", "SKYDDSTYP", "LAN", "KOMMUN", "AREA_HA")}
    def docs(nid):
        return nid, get_json(f"{REST}/omrade/{nid}/{urllib.parse.quote('Gällande')}/beslutsdokument")
    with cf.ThreadPoolExecutor(4) as ex:
        d = dict(ex.map(docs, areas))
    sel = []
    for nid, v in d.items():
        ds = [x for x in v if x.get("fileUrl")]
        nm = lambda x: (x.get("namn") or "").lower()  # noqa: E731
        good = [x for x in ds if re.search(r"beslu|besult|föreskr|foreskr|ordnings", nm(x))
                and not re.search(r"^bilaga|karta|artlista|inventering", nm(x))]
        good = good or [x for x in ds if not re.search(r"bilaga|karta|artlista|inventering", nm(x))] or ds
        sel += [[nid, x["id"], x.get("namn"), x.get("beslutsdatum"), x["fileUrl"]] for x in good]
    json.dump({"areas": areas, "sel": sel}, open(f"{w}/docs.json", "w"), ensure_ascii=False)
    print(f"{len(areas)} Gebiete, {len(sel)} Dokumente", file=sys.stderr)


def step_download(w):
    sel = json.load(open(f"{w}/docs.json"))["sel"]
    os.makedirs(f"{w}/pdf", exist_ok=True)
    def dl(s):
        fn = f"{w}/pdf/{s[0]}_{s[1]}.pdf"
        if os.path.exists(fn) and os.path.getsize(fn):
            return
        for k in range(4):
            try:
                open(fn, "wb").write(urllib.request.urlopen(s[4], timeout=180).read())
                return
            except Exception:
                time.sleep(5 * (k + 1))
    with cf.ThreadPoolExecutor(6) as ex:
        list(ex.map(dl, sel))


STOP = {"att", "och", "eller", "i", "på", "som", "för", "det", "är", "av", "med", "till", "inom", "den", "ska", "skall"}


def readable(t):
    ws = re.findall(r"[a-zåäö]+", t.lower())
    return len(ws) >= 50 and sum(x in STOP for x in ws) / len(ws) >= 0.06


def step_text(w):
    os.makedirs(f"{w}/txt", exist_ok=True)
    env = {**os.environ, "OMP_THREAD_LIMIT": "1"}
    def go(fn):
        out = f"{w}/txt/{fn[:-4]}.txt"
        if os.path.exists(out):
            return
        p = f"{w}/pdf/{fn}"
        t = subprocess.run(["pdftotext", "-layout", p, "-"], capture_output=True, timeout=120).stdout.decode("utf8", "replace")
        if not readable(t):  # Scan ohne (brauchbare) Textebene: die ersten 10 Seiten erkennen
            tmp = f"{w}/ocr_{fn[:-4]}"
            os.makedirs(tmp, exist_ok=True)
            subprocess.run(["pdftoppm", "-r", "150", "-gray", "-l", "10", p, tmp + "/p"], capture_output=True, timeout=600)
            t = "\f".join(subprocess.run(["tesseract", f"{tmp}/{im}", "-", "-l", "swe"], capture_output=True, timeout=600,
                                          env=env).stdout.decode("utf8", "replace") for im in sorted(os.listdir(tmp)))
            subprocess.run(["rm", "-rf", tmp])
        open(out, "w").write(t)
    fs = sorted(f for f in os.listdir(f"{w}/pdf") if open(f"{w}/pdf/{f}", "rb").read(5) == b"%PDF-")
    with cf.ThreadPoolExecutor(os.cpu_count() or 4) as ex:
        list(ex.map(go, fs))


# ---------- Erkennung der Regel aus dem Text ----------
def despace(t):
    # "a t t c a m p a" -> "attcampa": sequences of >=3 single letters separated by single spaces
    return re.sub(r'(?:\b\w ){3,}\w\b', lambda m: m.group(0).replace(' ',''), t)
def norm(t):
    t=t.replace('\f','\n'); t=re.sub(r'-\s*\n\s*(\w)',r'\1',t); t=re.sub(r'[ \t]+',' ',t); t=despace(t); t=re.sub(r'\s+',' ',t)
    t=re.sub(r't ?ä ?l ?t ?a','tälta',t); t=re.sub(r'(att|\*|,)(tält)',r'\1 \2',t); t=re.sub(r'(tälta|campa)(eller|och|samt|mer)',r'\1 \2',t); t=re.sub(r'(eller|och)(tälta)',r'\1 \2',t); return t
TENT=re.compile(r'((?<![a-zåäö])tält(a|ning|ande)?\b|sätta upp tält|ha tält|\bcampa\b|campera|övernatta\b|övernattning|bivack|nattläger)',re.I)
END=re.compile(r'[;•«»▪]|,\s*(?=\d{1,2}[\.\)]?\s|[+e*-]\s)|\s\d{1,2}[\.\)]\s|\s[+*]\s|\.\s(?=[A-ZÅÄÖ])|\s-\s?(?=[a-zåäö])|,\s+(?:att|samt att)\s')
NUM={'en':1,'ett':1,'1':1,'två':2,'2':2,'tre':3,'3':3,'fyra':4,'4':4}
FORB=re.compile(r'förbjud|förbud|förbu|inte tillåtet|ej tillåtet|gälla att|iakttag',re.I)
def clause(t,m):
    tail=t[m.start():m.start()+220]; e=END.search(tail,8); tail=tail[:e.start()] if e else tail[:160]
    pre=t[max(0,m.start()-90):m.start()]; ps=list(END.finditer(pre)); pre=pre[ps[-1].end():] if ps else pre[-40:]
    return (pre+tail).strip()
def classify(c):
    c=c.lower()
    if re.search(r'campingkök|lägerverksamhet|tältläger för',c) and not re.search(r'\btält(a|ning)?\b(?!läger)',c): return None
    if not re.search(r'tält|campa|camper|övernatt|bivack|nattläger',c): return None
    if re.search(r'övernatt\w* i (husvagn|husbil|bil|båt|fordon)',c) and not re.search(r'tält|campa',c): return None
    if re.search(r'^(fotografera|information|besök)',c): return None
    if re.search(r'(ej|inte) (utgöra )?hinder för (tältning|att tälta|tält)',c): return ('frei',None)
    n=None
    m=re.search(r'(mer än|längre än|fler än|utöver|högst|max|maximalt|längst)\s*(tid än\s*)?(en|ett|två|tre|fyra|\d)\s*(natt|nätter|dygn|övernattning)',c) or re.search(r'(en|ett|två|tre|\d)\s*(natt|nätter|dygn)\w*\s*(i följd|i sträck|i rad)',c)
    if m:
        g=[x for x in m.groups() if x in NUM]; n=NUM[g[0]] if g else None
    lager=re.search(r'(annat än|utom|förutom|endast|bara|utanför)[^.]{0,70}(anvis|anordn|iordning|markera|särskil|lägerpl|tältpl|angiv|skylt|avsedd|campingplats|rastplats|eldplats)',c)
    if lager: return ('lager',n)
    if n: return ('kurz',n)
    if re.search(r'kl\.?\s*\d|klockan|\d{1,2}[.:]?\d{0,2}\s*[-–]\s*0?6',c): return ('nacht',None)
    if re.search(r'under tiden|mellan den|\d{1,2}\s*(jan|feb|mars|april|maj|juni|juli|aug|sep|okt|nov|dec)',c): return ('saison',None)
    if re.search(r'utan (länsstyrelsens|förvaltarens|kommunens)? ?tillstånd',c): return ('verboten',None)
    return ('verboten',None)


def step_rules(w):
    D = json.load(open(f"{w}/docs.json"))
    A, sel = D["areas"], D["sel"]
    old = json.load(open(RULES, encoding="utf-8")) if os.path.exists(RULES) else {"gebiete": {}}
    out = {}
    order = ["frei", "lager", "kurz", "nacht", "saison", "verboten"]
    for i, p in A.items():
        docs = []
        for ii, did, name, date, url in sel:
            fn = f"{w}/txt/{i}_{did}.txt"
            if ii != i or not os.path.exists(fn):
                continue
            t = norm(open(fn).read())
            found = []
            for m in TENT.finditer(t):
                cl = clause(t, m)
                r = classify(cl)
                if not r:
                    continue
                head = t[max(0, m.start() - 6000):m.start()]
                if r[0] not in ("frei",) and not FORB.search(head) and not re.match(r"^[A-C]?\s?\d{1,2}[\.\)]?\s", cl) \
                        and r[0] == "verboten":
                    continue
                found.append({"rule": r[0], "n": r[1], "clause": cl[:220]})
            docs.append({"doc": name, "date": date or 0, "url": url, "found": found,
                         "ok": len(t) > 1500 and bool(re.search(r"föreskrift|förbjud|förbud", t, re.I))})
        docs.sort(key=lambda d: -d["date"])
        withr = [d for d in docs if d["found"]]
        if withr:
            best = sorted(withr[0]["found"], key=lambda f: order.index(f["rule"]))[0]
            rule, n, src = best["rule"], best["n"], withr[0]
        else:
            rule, n, best = ("frei" if any(d["ok"] for d in docs) else "unklar"), None, None
            src = docs[0] if docs else None
        note = ""
        if p["SKYDDSTYP"].startswith("Djur"):
            rule, n, note = "verboten", None, "Tier-/Vogelschutzgebiet: Betreten zeitweise verboten"
        if rule == "nacht":
            rule, note = "verboten", "Zelte nachts verboten"
        if rule == "saison":
            rule = "unklar"
        e = {"name": p["NAMN"], "typ": p["SKYDDSTYP"], "rule": rule, "check": "auto"}
        if n:
            e["n"] = n
        if note:
            e["note"] = note
        if src:
            e["url"], e["doc"] = src["url"], src["doc"]
        if best and rule != "frei":
            e["quote"] = best["clause"]
        prev = old["gebiete"].get(i)
        out[i] = prev if prev and prev.get("check") == "hand" else e
    json.dump({"stand": time.strftime("%Y-%m-%d"), "quelle": "Naturvårdsverket, Beschlüsse der Schutzgebiete (föreskrifter)",
               "gebiete": out}, open(RULES, "w", encoding="utf-8"), ensure_ascii=False, indent=1, sort_keys=True)
    print(f"{len(out)} Gebiete -> {RULES}", file=sys.stderr)


if __name__ == "__main__":
    work, step = sys.argv[1], sys.argv[2]
    os.makedirs(work, exist_ok=True)
    {"docs": step_docs, "download": step_download, "text": step_text, "rules": step_rules}[step](work)
