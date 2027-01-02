import "./style.css";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Geolocation } from "@capacitor/geolocation";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Share } from "@capacitor/share";
import { bboxOf, climb, cumulativeKm, haversineKm, indexAtKm, pointAtKm, projectOnLine, type LonLat } from "./geo";
import { CAT_INFO, EXTRA_LABELS, loadCamp, loadPois, poisAlongRoute, tentInfo, withPinned, type Cat, type Poi, type PoiIndex, type RoutePoi } from "./pois";
import { accessText, badAccess, isUnreachable, stageTrack, trimAccess, type Access } from "./access";
import { BOOKABLE, contactHtml, contactInline } from "./booking";
import { budgetFor, officialAround, PIN_MAX_OFF_KM, rankSleep, shelterNear, sleepExtra, spotNote, waterLabel, type Candidate } from "./sleep";
import { alternativesNear, fitToDays, inReach, planStages, toDayPlan, type DayPlan, type Stage } from "./stages";
import { brouterRoute, parseGpx, PROFILE_INFO, toGpx, type RouteProfile } from "./route";
import { appendPoint, assemble, fromPlan, insertPoint, markRoutedDirty, movePoint, pendingLegs, removePoint, type Editable } from "./legs";
import { feasibleKm, headwind, smhiFireRisk, smhiForecast, windDirName, type WeatherHour } from "./weather";
import { compareRegions, REGIONS, type Region } from "./regions";
import { BLANK_STYLE, createMap, offlineStyle, ONLINE_STYLE, type MapView, type SatOptions } from "./map";
import { cellAt, decodeCell, compass, GRASS_HINT, MEADOW, MEADOW_HINT, RESERVE_HINT, loadGrid, loadTestRegions, regionFor, scan, type ScanResult } from "./eignung";
import { deletePack, downloadPack, isOnline, listPacks, type TilePack } from "./offline";
import {
  exportPlanFile, importPlanFile, loadChecks, loadCustomItems, loadPeople, loadPlan, saveChecks, saveCustomItems,
  addDays, daysInclusive, isIsoDate, savePeople, savePlan, syncTripDates, tripDays, type Person, type TourPlan,
} from "./plan";
import { load, save, saveQuiet } from "./store";
import { applyLagerplaetze, applyPruefung, resolvePins } from "./official";
import { avoidAuto, covered, forbiddenHere, loadReserves, needsReserveCheck, reservesLoaded, sleepVerdict } from "./reserves";
import { connect, disconnect, getState, initSync, loadConfig, makeSyncCode, normalizeRepo, parseSyncCode, syncNow, type Conflict, type SyncConfig } from "./sync";
import { PACKLISTE, VOR_DER_TOUR, type CheckGroup } from "./content/checklists";
import { buildSummary, summaryOutdated } from "./summary";
import { ALLEMANSRAETT, NOTFALL_INFO, SCHWEDISCH_SAETZE, XIAOMI_HILFE } from "./content/texts";
import transportRules from "../data/transport-rules.json";

// ---------- Zustand ----------
type Tab = "planen" | "unterwegs" | "listen" | "notfall" | "mehr";

const S = {
  tab: "planen" as Tab,
  index: null as PoiIndex | null,
  plan: null as unknown as TourPlan,
  cum: [] as number[],
  routePois: [] as RoutePoi[],
  stages: [] as Stage[],
  days: [] as DayPlan[],
  /** Wunsch-km, mit denen die Etappen tatsächlich geplant sind (angehoben, wenn die Tage sonst nicht reichen) */
  fitTargetKm: 0,
  visible: new Set<Cat>(["vindskydd", "lager", "camping", "stf", "badplats"]),
  nextCats: new Set<Cat>(["badplats", "wasser", "supermarkt", "vindskydd", "lager", "camping"]),
  pos: null as LonLat | null,
  posAccuracy: 0,
  online: navigator.onLine,
  packs: [] as TilePack[],
  addMode: false,
  showAllPois: false,
  weather: null as null | { at: string; hours: WeatherHour[]; fire?: { date: string; fwi: number; idx?: number }[] },
  checks: {} as Record<string, boolean>,
  custom: [] as { id: string; group: string; title: string }[],
  people: [] as Person[],
  mapSource: "auto" as string,
  busy: "",
  sat: false,
  esriKey: "",
  pickMode: false,
  eigRadius: 500,
  check: null as null | { center: LonLat; token: number },
  sync: { cfg: null as SyncConfig | null, last: "", error: "", dirty: false, busy: false },
  cycle: false,
  layersOpen: false,
  gps: "wartet" as "wartet" | "ok" | "verweigert" | "fehler",
  routing: "",
  /** Berechnete Zufahrten zu Schlafplätzen (Schlüssel: accessKey) */
  access: {} as Record<string, Access>,
  accessBusy: false,
  /** Liegt ein Schlafplatz im Schutzgebiet? (Schlüssel: accessKey, aus der Eignungskarte) */
  reserve: {} as Record<string, boolean>,
  /** Test-Modus: Position, Uhrzeit und gefahrene km von Hand setzen */
  fake: { on: false, picking: false, time: "14:00", km: 20 },
  /** Umkreis (km) für offizielle Alternativen zum geplanten Schlafplatz */
  altRadius: 5,
  /** Zusätzlich auf der Karte gezeigte Plätze (Alternativen abseits des Korridors) */
  extraPois: [] as Poi[],
};

let mv: MapView;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const panel = () => $("#panel");

// ---------- Hilfen ----------
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const km = (v: number, digits = 0) => `${v.toLocaleString("de-DE", { maximumFractionDigits: digits, minimumFractionDigits: digits })} km`;
const poiName = (p: Poi) => p.name || CAT_INFO[p.cat].label;

function toast(msg: string, ms = 2600, action?: { label: string; run: () => void | Promise<void> }) {
  // Immer nur eine Meldung zeigen, sonst stapeln sie sich übereinander
  document.querySelectorAll(".toast").forEach((x) => x.remove());
  const t = document.createElement("div");
  t.className = "toast";
  t.setAttribute("role", "status");
  t.textContent = msg;
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.addEventListener("click", () => { t.remove(); void action.run(); });
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), action ? Math.max(ms, 8000) : ms);
}

/** Meldung mit „Rückgängig“: stellt den Plan von vor der Änderung wieder her. */
function toastUndoPlan(msg: string, before: TourPlan) {
  toast(msg, 8000, {
    label: "Rückgängig",
    run: async () => {
      S.plan = before;
      await savePlan(S.plan);
      recompute();
      if (S.plan.line.length > 1) mv.fit(bboxOf(S.plan.line));
      render();
      toast("Wiederhergestellt");
    },
  });
}

function dateOfDay(day: number): Date | null {
  if (!S.plan.startDate) return null;
  const d = new Date(S.plan.startDate + "T12:00:00");
  d.setDate(d.getDate() + day - 1);
  return d;
}
const fmtDate = (d: Date | null) => (d ? d.toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "numeric" }) : "");

function openSheet(html: string, bind?: (el: HTMLElement) => void) {
  const sh = $("#sheet");
  const wasOpen = !sh.hidden;
  sh.innerHTML = `<button class="close" aria-label="Schließen">✕</button>${html}`;
  sh.hidden = false;
  sh.scrollTop = 0;
  sh.setAttribute("role", "dialog");
  // Zurück-Taste (Android) bzw. Browser-Zurück schließt das Fenster statt die App zu verlassen
  if (!wasOpen) history.pushState({ sheet: true }, "");
  sh.querySelector(".close")!.addEventListener("click", closeSheet);
  bind?.(sh);
}
function closeSheet() {
  const sh = $("#sheet");
  if (sh.hidden) return;
  sh.hidden = true;
  if (S.check) { S.check = null; mv?.setCheck(null); }
  if (history.state?.sheet) { pendingBack++; history.back(); }
}
/** Eigene history.back()-Aufrufe, deren popstate nichts schließen soll. */
let pendingBack = 0;
window.addEventListener("popstate", () => {
  if (pendingBack > 0) { pendingBack--; return; }
  const sh = $("#sheet");
  if (sh.hidden) return;
  // Rückfragen (z. B. Sync-Konflikt) hängen am Schließen-Knopf
  const close = sh.querySelector<HTMLElement>(".close");
  if (close) close.click(); else closeSheet();
});

async function shareFile(name: string, content: string, mime: string, title: string) {
  if (Capacitor.isNativePlatform()) {
    const r = await Filesystem.writeFile({ path: name, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title, files: [r.uri], dialogTitle: title });
  } else {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type: mime }));
    a.download = name;
    a.click();
  }
}

function pickFile(accept: string): Promise<string | null> {
  return new Promise((resolve) => {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = accept;
    inp.onchange = async () => resolve(inp.files?.[0] ? await inp.files[0].text() : null);
    inp.click();
  });
}

async function importGpxText(text: string) {
  try {
    const { name, line } = parseGpx(text);
    const before = S.plan;
    S.plan = { ...S.plan, name, line, waypoints: [line[0], line[line.length - 1]], cuts: [0, line.length - 1], legFixed: [true], pinned: [], done: [] };
    await savePlan(S.plan);
    recompute();
    mv.fit(bboxOf(line));
    render();
    if (before.line.length > 1) toastUndoPlan(`Route „${name}“ importiert, alte Route ersetzt`, before);
    else toast(`Route „${name}“ importiert`);
  } catch (e) {
    toast(String((e as Error).message));
  }
}

async function importPlanText(text: string) {
  try {
    const { plan, checks } = importPlanFile(text);
    const before = S.plan;
    S.plan = plan;
    if (checks) { S.checks = { ...S.checks, ...checks }; await saveChecks(S.checks); }
    await savePlan(S.plan);
    recompute();
    if (plan.line.length > 1) mv.fit(bboxOf(plan.line));
    render();
    if (before.line.length > 1) toastUndoPlan("Plan importiert, alter Plan ersetzt", before);
    else toast("Plan importiert");
  } catch (e) {
    toast(String((e as Error).message));
  }
}

// ---------- Dateien von außen ("Öffnen mit …" / "Teilen") ----------
interface IncomingFile { name?: string; text?: string; error?: string }
const IncomingFilePlugin = registerPlugin<{
  take(): Promise<IncomingFile>;
  addListener(ev: "fileOpened", cb: (f: IncomingFile) => void): Promise<unknown>;
}>("IncomingFile");

async function handleIncoming(f: IncomingFile) {
  if (f.error) return toast(f.error, 4000);
  const text = f.text?.trim();
  if (!text) return;
  const isPlan = text.startsWith("{");
  if (!isPlan && !/<gpx[\s>]/i.test(text)) return toast("Das ist keine GPX-Datei", 4000);
  if (S.plan.line.length > 1 && !confirm(`Die aktuelle Route „${S.plan.name}“ ersetzen?`)) return;
  setTab("planen");
  await (isPlan ? importPlanText(text) : importGpxText(text));
}

async function initIncoming() {
  if (!Capacitor.isNativePlatform()) return;
  await IncomingFilePlugin.addListener("fileOpened", (f) => { handleIncoming(f); });
  await handleIncoming(await IncomingFilePlugin.take());
}

// ---------- Berechnung ----------
function recompute() {
  const line = S.plan.line;
  if (line.length > 1 && S.index) {
    S.cum = cumulativeKm(line);
    rememberPins();
    S.routePois = withPinned(poisAlongRoute(S.index, line, 3, S.cum), S.index, line, S.cum, S.plan.pinned);
    const extra = sleepExtra(S.index), avoid = avoidIds();
    const run = (st: typeof S.plan.settings) => toDayPlan(planStages(line, S.cum, S.routePois, st, S.plan.pinned, extra, avoid), st.restAfter);
    // Die Reisedaten geben den Rahmen vor: reicht die Zeit nicht, plant die App längere Etappen (bis „höchstens“)
    const fit = fitToDays(run, S.plan.settings, tripDays(S.plan));
    S.days = fit.days;
    S.fitTargetKm = fit.targetKm;
    // Etappen mit Kalendertag (inkl. Ruhetage), damit „Tag 10“ überall dieselbe Etappe meint
    S.stages = S.days.filter((d) => d.stage).map((d) => d.stage!);
  } else {
    S.cum = [];
    S.routePois = [];
    S.stages = [];
    S.days = [];
    S.fitTargetKm = 0;
  }
  updateMap();
  scheduleAccess();
  checkReserves();
}

/** Fixierte Plätze über ihre Lage wiederfinden und die Lage im Plan festhalten. */
function rememberPins() {
  if (!S.index) return;
  const r = resolvePins(S.plan.pinned, S.plan.pinnedAt ?? [], S.index);
  const changed = JSON.stringify([r.pinned, r.refs]) !== JSON.stringify([S.plan.pinned, S.plan.pinnedAt ?? []]);
  S.plan.pinned = r.pinned;
  S.plan.pinnedAt = r.refs;
  // Ohne Sync-Meldung: am Plan selbst hat sich nichts geändert
  if (changed) saveQuiet("plan", S.plan).catch((e) => console.log(`[plan] ${(e as Error).message}`));
}

/** Liegt der Platz laut Eignungskarte in einem Schutzgebiet (nur außerhalb der Regeldatei gebraucht)? */
const inReserve = (p: Poi) => p.x.res === "1" || !!S.reserve[accessKey(p)];
const forbidden = (p: Poi) => forbiddenHere(p);

/** Regeldatei der Schutzgebiete einmal laden, danach neu planen (verbotene Plätze fliegen raus). */
function ensureReserves() {
  if (reservesLoaded()) return;
  loadReserves().then(() => {
    recompute();
    if ((S.tab === "planen" || S.tab === "unterwegs") && !panel().contains(document.activeElement)) render();
  }).catch((e) => console.log(`[schutzgebiet] ${(e as Error).message}`));
}

let reserveBusy = false;
/** Ohne Ergebnis geprüfte Plätze (Karte fehlt): in dieser Sitzung nicht erneut laden. */
const reserveFailed = new Set<string>();
/**
 * Außerhalb der Regeldatei (nördlich von Göteborg usw.): geplante Plätze gegen die Schutzgebiete der
 * Eignungskarte prüfen und allgemein warnen (nur WebApp: großer Download).
 */
async function checkReserves() {
  ensureReserves();
  if (reserveBusy || Capacitor.isNativePlatform()) return;
  const open = () => S.stages.map((s) => s.end).find((p): p is Poi => {
    if (!p || !needsReserveCheck(p) || p.x.res === "1" || covered(p.lon, p.lat)) return false;
    const k = accessKey(p);
    return S.reserve[k] === undefined && !reserveFailed.has(k);
  });
  reserveBusy = true;
  let hit = false;
  for (let p = open(); p; p = open()) {
    const key = accessKey(p);
    try {
      const reg = regionFor(p.lon, p.lat);
      const v = reg ? cellAt(await loadGrid(reg.id), p.lon, p.lat) : null;
      S.reserve[key] = v !== null && decodeCell(v).reserve;
      hit ||= S.reserve[key];
    } catch (e) {
      reserveFailed.add(key);
      console.log(`[schutzgebiet] ${(e as Error).message}`);
    }
  }
  reserveBusy = false;
  if (hit && (S.tab === "planen" || S.tab === "unterwegs") && !panel().contains(document.activeElement)) render();
}

/** Regel des Schutzgebiets für einen Schlafplatz als Zeile (leer, wenn nichts zu sagen ist). */
function reserveLine(p: Poi | null | undefined, pad = true): string {
  if (!p || !needsReserveCheck(p)) return "";
  const style = pad ? ' style="font-size:13px;padding-left:22px"' : ' style="font-size:13px"';
  const v = sleepVerdict(p);
  if (v) {
    const link = v.area?.url ? ` <a href="${esc(v.area.url)}" target="_blank" rel="noopener">Beschluss</a>` : "";
    const cls = v.level === "ok" ? "muted" : "warn";
    const icon = v.level === "forbidden" ? "⛔" : v.level === "warn" ? "⚠" : "🌲";
    return `<div class="${cls}"${style}>${icon} ${esc(v.text)}${link}</div>`;
  }
  if (covered(p.lon, p.lat) || !inReserve(p)) return "";
  return `<div class="warn"${style}>⚠ Schutzgebiet: Übernachten ist oft nur auf ausgewiesenen Plätzen erlaubt. Vorschriften des Gebiets prüfen.</div>`;
}
const reserveHtml = (s: Stage) => reserveLine(s.end);

// ---------- Zufahrt zum Schlafplatz ----------
const accessKey = (p: Poi) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;

/** Gespeicherte Zufahrt; nur gültig, wenn sie noch an der aktuellen Route beginnt. */
function accessOf(p: Poi | null | undefined): Access | undefined {
  const a = p ? S.access[accessKey(p)] : undefined;
  if (!a || S.plan.line.length < 2) return undefined;
  if (!a.ok) return a;
  const pr = projectOnLine(a.line[0], S.plan.line, S.cum);
  return pr.offKm < 0.06 ? { ...a, leaveKm: Math.abs(pr.alongKm - a.leaveKm) < 0.3 ? a.leaveKm : pr.alongKm } : undefined;
}

/** Zeltplatz-Kandidaten, zu denen kein brauchbarer Weg führt. */
function avoidIds(): Set<number> {
  const out = new Set<number>();
  for (const r of S.routePois) {
    if (avoidAuto(r.poi)) out.add(r.poi.id);
    if (r.poi.cat !== "zeltplatz") continue;
    const a = accessOf(r.poi);
    if (a && badAccess(r.poi, a)) out.add(r.poi.id);
  }
  return out;
}

let accessTimer = 0, accessRun = 0, accessRetries = 0;
function scheduleAccess() {
  clearTimeout(accessTimer);
  accessRun++;
  S.accessBusy = false;
  accessTimer = window.setTimeout(loadAccess, 1200);
}

/** Fragt für jeden Schlafplatz den fahrbaren Weg ab; Wildplätze ohne Weg fliegen raus und die Etappen werden neu verteilt. */
async function loadAccess() {
  if (!S.online || S.routing) return;
  const todo = S.stages.filter((s) => s.end && !accessOf(s.end));
  if (!todo.length) return;
  const run = ++accessRun;
  const { line } = S.plan, cum = S.cum;
  S.accessBusy = true;
  for (const s of todo) {
    const spot: LonLat = [s.end!.lon, s.end!.lat];
    let a: Access | null = null, stop = false;
    try {
      const at = pointAtKm(line, cum, s.toKm);
      a = trimAccess(await brouterRoute([[at[0], at[1]], spot], S.plan.profile ?? "familie"), spot, line, cum, s.toKm);
    } catch (e) {
      const msg = (e as Error).message;
      console.log(`[zufahrt] Tag ${s.day}: ${msg}`);
      if (isUnreachable(msg)) a = { ok: false, leaveKm: s.toKm, km: 0, walkM: 0, line: [] };
      else stop = true; // Netz weg oder Server gesperrt: später erneut
    }
    if (run !== accessRun) return;
    if (stop) {
      if (accessRetries++ < 5) accessTimer = window.setTimeout(loadAccess, 120_000 * accessRetries);
      break;
    }
    accessRetries = 0;
    S.access[accessKey(s.end!)] = a!;
    // Der öffentliche Router sperrt bei zu vielen schnellen Anfragen
    await new Promise((r) => setTimeout(r, 1000));
    if (run !== accessRun) return;
  }
  S.accessBusy = false;
  const keys = Object.keys(S.access);
  for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete S.access[k];
  await saveQuiet("access", S.access).catch((e) => console.log(`[zufahrt] ${(e as Error).message}`));
  if (run !== accessRun) return;
  const pins = new Set(S.plan.pinned);
  if (S.stages.some((s) => { const a = accessOf(s.end); return s.end && a && badAccess(s.end, a) && !pins.has(s.end.id); })) recompute();
  else updateMap();
  if ((S.tab === "planen" || S.tab === "unterwegs") && !panel().contains(document.activeElement)) render();
}

function accessHtml(s: Stage): string {
  if (!s.end) return "";
  const a = accessOf(s.end);
  if (!a) return `<div class="muted" style="font-size:13px;padding-left:22px">↪ Zufahrt noch nicht berechnet${S.online ? " (läuft, dauert kurz)" : " (braucht Internet)"}</div>`;
  const txt = accessText(a, [s.end.lon, s.end.lat], S.plan.line, S.cum, prevLeaveKm(s));
  return `<div class="${a.ok ? "muted" : "warn"}" style="font-size:13px;padding-left:22px">↪ ${esc(txt)}</div>`;
}

const prevStage = (s: Stage): Stage | null => S.stages[S.stages.findIndex((x) => x.day === s.day) - 1] ?? null;
function prevLeaveKm(s: Stage): number {
  const a = accessOf(prevStage(s)?.end);
  return a?.ok ? a.leaveKm : s.fromKm;
}

/** Etappe als GPX: vom letzten Schlafplatz über die Route bis an den neuen, mit Wegpunkten für Abzweig und Platz. */
function exportStage(s: Stage) {
  const prev = prevStage(s), acc = accessOf(s.end);
  const pts = stageTrack(S.plan.line, S.cum, s, prev?.end ? { end: prev.end, acc: accessOf(prev.end) } : null, acc);
  const wpts: { name: string; p: LonLat }[] = [];
  if (acc?.ok && acc.km >= 0.03) wpts.push({ name: "Abzweig zum Schlafplatz", p: acc.line[0] });
  if (s.end) wpts.push({ name: `Schlafplatz Tag ${s.day}: ${poiName(s.end)}`, p: [s.end.lon, s.end.lat] });
  return shareFile(`etappe-tag-${s.day}.gpx`, toGpx(`Tag ${s.day}: ${s.end ? poiName(s.end) : "Ziel"}`, pts, wpts), "application/gpx+xml", "Etappe öffnen mit …");
}

/** Auf „Unterwegs“ zeigt die Karte dieselben Kategorien wie „Was kommt als Nächstes“, sonst die Kartenebenen. */
function mapCats(): Set<Cat> {
  return S.tab === "unterwegs" ? S.nextCats : S.visible;
}

function updateMap() {
  if (!mv) return;
  mv.setRoute(S.plan.line);
  mv.setWaypoints(S.tab === "planen" ? S.plan.waypoints : [], S.tab === "planen");
  mv.setStages(S.stages);
  mv.setAccess(S.stages.flatMap((s) => {
    const a = accessOf(s.end);
    return s.end && a?.ok ? [[...a.line, [s.end.lon, s.end.lat] as LonLat]] : [];
  }));
  let pois = S.plan.line.length > 1 && !S.showAllPois ? S.routePois.map((r) => r.poi) : S.index?.all ?? [];
  let cats = mapCats();
  if (S.extraPois.length && pois !== S.index?.all) {
    const have = new Set(pois.map((p) => p.id));
    pois = [...pois, ...S.extraPois.filter((p) => !have.has(p.id))];
    cats = new Set([...cats, ...S.extraPois.map((p) => p.cat)]);
  }
  mv.setPois(pois, cats);
  mv.setPosition(S.pos);
}

/** Aktuelle Uhrzeit; im Test-Modus die eingestellte. */
function nowTime(): Date {
  const d = new Date();
  if (S.fake.on) {
    const [h, m] = S.fake.time.split(":").map(Number);
    d.setHours(h || 0, m || 0, 0, 0);
  }
  return d;
}

/** Heute gefahrene km: im Test-Modus eingestellt, sonst aus der Position auf der Route. */
function kmToday(along: number, stage: Stage | null): number {
  if (S.fake.on) return S.fake.km;
  return stage ? Math.max(0, along - stage.fromKm) : 0;
}

function currentAlong(): { along: number; off: number } | null {
  if (!S.pos || S.plan.line.length < 2) return null;
  const pr = projectOnLine(S.pos, S.plan.line, S.cum);
  return { along: pr.alongKm, off: pr.offKm };
}

function todayStage(): Stage | null {
  const rides = S.days.filter((d) => d.stage).map((d) => d.stage!);
  if (!rides.length) return null;
  const cur = currentAlong();
  if (cur && cur.off < 5) return rides.find((s) => cur.along >= s.fromKm && cur.along < s.toKm) ?? rides[rides.length - 1];
  const now = new Date();
  const byDate = rides.find((s) => {
    const d = dateOfDay(s.day);
    return d && d.toDateString() === now.toDateString();
  });
  return byDate ?? rides.find((s) => !S.plan.done.includes(s.day)) ?? rides[0];
}

// ---------- Kartenquelle ----------
async function chooseMapStyle() {
  S.packs = await listPacks();
  const want = S.mapSource;
  if (want !== "auto") {
    const pack = S.packs.find((p) => p.region === want);
    if (pack) return mv.setStyle(offlineStyle(pack.uri, pack.region));
  }
  if (S.online) return mv.setStyle(ONLINE_STYLE);
  // Offline: Paket nehmen, das die Route bzw. Position abdeckt
  const ref = S.pos ?? S.plan.line[0];
  const pack =
    S.packs.find((p) => {
      const r = REGIONS.find((x) => x.id === p.region);
      return r && ref && ref[0] >= r.bbox[0] && ref[0] <= r.bbox[2] && ref[1] >= r.bbox[1] && ref[1] <= r.bbox[3];
    }) ?? S.packs[0];
  mv.setStyle(pack ? offlineStyle(pack.uri, pack.region) : BLANK_STYLE);
}

// ---------- Kartengröße: Ziehleiste + Vollbild ----------
function applyMapHeight(frac: number) {
  $("#app").style.setProperty("--map-h", `${Math.round(frac * 1000) / 10}dvh`);
}

function setMapFull(on: boolean) {
  $("#app").classList.toggle("mapfull", on);
  const b = $("#mapfull");
  b.textContent = on ? "⤡" : "⤢";
  b.setAttribute("aria-label", on ? "Karte verkleinern" : "Karte vergrößern");
  setTimeout(() => mv?.map.resize(), 50);
}

async function initSplitter() {
  const app = $("#app");
  const bar = $("#splitter");
  let frac = await load<number>("mapHeight", 0.42);
  applyMapHeight(frac);
  $("#mapfull").addEventListener("click", (e) => {
    e.stopPropagation();
    setMapFull(!app.classList.contains("mapfull"));
  });
  let dragging = false;
  let frame = 0;
  bar.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    dragging = true;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add("drag");
  });
  bar.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const vh = window.innerHeight;
    const top = $("#map").getBoundingClientRect().top;
    const reserve = $("#tabs").getBoundingClientRect().height + bar.getBoundingClientRect().height + 60;
    const px = Math.min(Math.max(e.clientY - top, vh * 0.12), vh - top - reserve);
    frac = px / vh;
    if (app.classList.contains("mapfull")) setMapFull(false);
    applyMapHeight(frac);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => mv?.map.resize());
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    bar.classList.remove("drag");
    mv?.map.resize();
    save("mapHeight", frac);
  };
  bar.addEventListener("pointerup", end);
  bar.addEventListener("pointercancel", end);
  window.addEventListener("resize", () => mv?.map.resize());
}

// ---------- Darstellung: Tabs ----------
function setTab(tab: Tab) {
  S.tab = tab;
  document.querySelectorAll("nav#tabs button").forEach((b) => b.classList.toggle("active", (b as HTMLElement).dataset.tab === tab));
  $("#app").classList.toggle("nomap", tab === "listen" || tab === "mehr");
  if (tab !== "planen") S.addMode = false;
  render();
  panel().scrollTop = 0;
  updateMap();
  setTimeout(() => mv?.map.resize(), 50);
}

function render() {
  const fn = { planen: renderPlanen, unterwegs: renderUnterwegs, listen: renderListen, notfall: renderNotfall, mehr: renderMehr }[S.tab];
  panel().innerHTML = fn();
  bindCommon();
  ({ planen: bindPlanen, unterwegs: bindUnterwegs, listen: bindListen, notfall: bindNotfall, mehr: bindMehr })[S.tab]();
  renderHeader();
  if (mv && !S.pickMode) mv.map.getCanvas().style.cursor = S.addMode ? "crosshair" : "";
}

/** Kopfzeile: Netz und Sync-Zustand auf einen Blick; Tipp auf Sync öffnet die Einstellungen. */
function renderHeader() {
  const y = S.sync;
  const sync = !y.cfg ? "" : y.busy ? "⟳ Sync" : y.error ? "⚠️ Sync" : y.dirty ? "⟳ Sync" : "☁️ synchron";
  const title = !y.cfg ? "" : y.error ? `Sync-Problem: ${y.error}` : y.dirty ? "Änderungen werden hochgeladen" : `Zuletzt abgeglichen ${y.last ? new Date(y.last).toLocaleString("de-DE") : "–"}`;
  $("#net").innerHTML = `${sync ? `<button id="syncBadge" class="badge${y.error ? " bad" : ""}" title="${esc(title)}">${sync}</button>` : ""}<span class="netstate ${S.online ? "" : "off"}" title="${S.online ? "Internet verfügbar" : "Kein Internet: Karte aus Paket, Routing und Wetter pausieren"}">${S.online ? "online" : "⚠ offline"}</span>`;
  $("#syncBadge")?.addEventListener("click", () => setTab("mehr"));
}

function catChips(set: Set<Cat>, cats: Cat[], name: string) {
  return `<div class="chips">${cats
    .map((c) => `<button class="chip ${set.has(c) ? "on" : ""}" data-${name}="${c}">${CAT_INFO[c].icon} ${esc(CAT_INFO[c].label)}</button>`)
    .join("")}</div>`;
}

function bindCommon() {
  panel().querySelectorAll<HTMLElement>("[data-layer]").forEach((b) =>
    b.addEventListener("click", () => {
      const c = b.dataset.layer as Cat;
      S.visible.has(c) ? S.visible.delete(c) : S.visible.add(c);
      b.classList.toggle("on");
      mv.setVisibleCats(S.visible);
      save("visibleCats", [...S.visible]);
    }),
  );
}

// ---------- Planen ----------
function renderPlanen(): string {
  const p = S.plan;
  const hasRoute = p.line.length > 1;
  const total = hasRoute ? S.cum[S.cum.length - 1] : 0;
  const rideDays = S.stages.length;
  const allDays = S.days.length;
  let html = "";

  if (!S.index) html += `<div class="card muted">${esc(S.busy || "Lade Ortsdaten …")}</div>`;

  const active = (Object.keys(CAT_INFO) as Cat[]).filter((c) => S.visible.has(c));
  html += `<details class="fold" id="layersFold" ${S.layersOpen ? "open" : ""}><summary><b>Kartenebenen</b> <span class="muted">${active.map((c) => CAT_INFO[c].icon).join(" ")}${S.cycle ? " 🚲" : ""} · ${active.length} aktiv</span></summary>
    ${catChips(S.visible, Object.keys(CAT_INFO) as Cat[], "layer")}
    <div class="chips"><button class="chip ${S.cycle ? "on" : ""}" id="cycleLayer">🚲 Offizielle Radrouten${S.online ? "" : " (nur online)"}</button></div></details>`;

  if (!hasRoute) {
    html += `<h2>1. Region wählen</h2>
      <p class="muted">Dichte pro 1.000 km² aus OpenStreetMap. Punkte: gewichtet nach eurem Konzept (Badestellen und Schlafplätze zählen am meisten). Antippen zeigt die Region.</p>
      <div class="card"><table><tr><th>Region</th><th class="num">Punkte</th><th class="num">🏊</th><th class="num">⛺</th><th class="num">🏕️</th><th class="num">🚆</th></tr>
      ${
        S.index
          ? compareRegions(S.index)
              .map(
                (s) => `<tr class="click" data-region="${s.region.id}"><td><b>${esc(s.region.name)}</b><br><span class="muted">${esc(s.region.hint)}</span></td>
                <td class="num"><b>${s.score}</b></td><td class="num">${(s.density.badplats ?? 0).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td><td class="num">${(s.density.vindskydd ?? 0).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
                <td class="num">${(s.density.camping ?? 0).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td><td class="num">${(s.density.bahnhof ?? 0).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td></tr>`,
              )
              .join("")
          : ""
      }</table></div>`;
  }

  html += `<h2>${hasRoute ? "Route" : "2. Route erstellen"}</h2><div class="card">
    <div class="row">
      <button class="btn ${S.addMode ? "on" : "secondary"}" id="addMode">${S.addMode ? "Punkte setzen: an" : "📍 Punkte auf Karte setzen"}</button>
      <button class="btn" id="calcRoute" ${p.waypoints.length < 2 || S.routing ? "disabled" : ""}>${S.routing ? esc(S.routing) : hasRoute ? "Neu berechnen" : "Route berechnen"}</button>
      <button class="btn secondary" id="importGpx">GPX importieren</button>
    </div>
    <div class="row" style="margin-top:6px"><label>Routenprofil <select id="profile">${(Object.keys(PROFILE_INFO) as RouteProfile[])
      .map((k) => `<option value="${k}" ${(p.profile ?? "familie") === k ? "selected" : ""}>${esc(PROFILE_INFO[k].label)}</option>`)
      .join("")}</select></label></div>
    <p class="muted" style="margin:4px 0">${esc(PROFILE_INFO[p.profile ?? "familie"].hint)}.</p>
    ${hasRoute ? `<details class="muted"><summary>So änderst du die Route auf der Karte</summary><ul style="margin:4px 0;padding-left:18px"><li>Punkt ziehen: verschieben</li><li>Linie anfassen und ziehen: neuer Zwischenpunkt</li><li>Punkt antippen: löschen</li></ul>Neu berechnet wird nur das geänderte Stück. Strecken aus einer GPX-Datei bleiben sonst unverändert.</details>` : ""}
    ${
      p.waypoints.length
        ? `<div style="margin-top:8px">${p.waypoints
            .map((w, i) => `<div class="row between list-item"><span>${i === 0 ? "Start" : i === p.waypoints.length - 1 ? "Ziel" : `Zwischenpunkt ${i}`} <span class="muted">${w[1].toFixed(3)}, ${w[0].toFixed(3)}</span></span><button class="btn small danger" data-delwp="${i}" aria-label="Punkt löschen">✕</button></div>`)
            .join("")}</div>`
        : `<p class="muted">Tippe „Punkte auf Karte setzen“ und dann Start, Zwischenpunkte und Ziel auf die Karte. Die Route wird sofort berechnet. Das Fahrrad-Routing (BRouter) braucht Internet.</p>`
    }
    ${hasRoute ? `<p><b>${esc(p.name)}</b>: ${km(total)} · ${S.routePois.length} Orte im 3-km-Korridor</p>
      <div class="row"><button class="btn small secondary" id="toggleAll">${S.showAllPois ? "Nur Orte an der Route" : "Alle Orte zeigen"}</button>
      <button class="btn small danger" id="resetRoute">Route löschen</button></div>` : ""}
  </div>`;

  if (hasRoute) {
    const st = p.settings;
    const avail = tripDays(p);
    const over = allDays > avail;
    const dated = isIsoDate(p.startDate);
    const lastDay = dated ? fmtDate(dateOfDay(allDays)) : "";
    const raised = S.fitTargetKm > st.targetKm;
    html += `<h2>Etappen</h2><div class="card">
      <div class="fields">
        <label>Erster Radtag <input type="date" id="startDate" value="${esc(p.startDate ?? "")}"></label>
        ${dated
          ? `<label>Letzter Radtag <input type="date" id="endDate" min="${esc(p.startDate!)}" max="${esc(addDays(p.startDate!, 59))}" value="${esc(p.endDate ?? "")}"></label>`
          : `<label>Tage gesamt <input type="number" inputmode="numeric" id="sDays" min="1" max="60" value="${st.days}"></label>`}
        <label>Ruhetag nach … Fahrtagen <input type="number" inputmode="numeric" id="sRest" min="0" max="10" value="${st.restAfter}"></label>
        <label>km/Tag mindestens <input type="number" inputmode="numeric" id="sMin" min="5" max="150" value="${st.minKm}"></label>
        <label>km/Tag höchstens <input type="number" inputmode="numeric" id="sMax" min="5" max="200" value="${st.maxKm}"></label>
        <label>km/Tag Wunsch <input type="number" inputmode="numeric" id="sTarget" min="5" max="200" value="${st.targetKm}"></label>
        <label>Warnen ab Hm/Tag <input type="number" inputmode="numeric" id="sMaxUp" min="50" step="50" value="${st.maxUp}"></label>
        <label>Warnen ab % Steigung <input type="number" inputmode="numeric" id="sSteep" min="2" max="20" value="${st.steepPct}"></label>
      </div>
      <p>${dated ? `Zeitraum ${esc(fmtDate(dateOfDay(1)))} bis ${esc(fmtDate(dateOfDay(avail)))}: <b>${avail} Tage</b>.<br>` : ""}
      ${rideDays} Fahrtage + ${allDays - rideDays} Ruhetage = <b class="${over ? "warn" : ""}">${allDays} Tage</b> von ${avail}${lastDay ? `, am Ziel ${esc(lastDay)}` : "."}
      ${over ? `<span class="warn">Die Route ist für ${avail} Tage zu lang, auch mit ${st.maxKm} km/Tag: „km/Tag höchstens“ erhöhen, weniger Ruhetage, kürzen oder ein Stück mit dem Zug fahren.</span>` : `<span class="nowrap">${avail - allDays === 1 ? "1 Puffertag" : `${avail - allDays} Puffertage`} übrig.</span>`}
      ${raised && !over ? `<br><span class="warn">Damit die Route in die Tage passt, sind die Etappen auf etwa ${Math.round(S.fitTargetKm)} km/Tag geplant statt ${st.targetKm}.</span>` : ""}</p>
      <p class="muted">Höhenmeter zählen mit: ${st.hmPerKm} Hm ≈ 1 km mehr. ${p.pinned.length ? `${p.pinned.length} Schlafplatz/-plätze von Hand fixiert. <button class="btn small secondary" id="unpin">Zurücksetzen</button>` : ""}</p>
      <div class="row"><button class="btn secondary" id="sharePlan">Plan teilen</button><button class="btn secondary" id="importPlan">Plan importieren</button></div>
    </div>`;
    html += S.days.map((d) => dayCard(d)).join("");
  } else {
    html += `<div class="row"><button class="btn secondary" id="importPlan">Plan von anderem Handy importieren</button></div>`;
  }
  return html;
}

/** Kleines Höhenprofil der Etappe; steile Stellen rot. */
function elevationSvg(s: Stage): string {
  const line = S.plan.line, cum = S.cum;
  if (line.length < 2 || line[0][2] === undefined) return "";
  const N = 120, W = 300, H = 44;
  const pts: [number, number][] = [];
  let j = 0;
  for (let k = 0; k <= N; k++) {
    const kmAt = s.fromKm + ((s.toKm - s.fromKm) * k) / N;
    while (j < cum.length - 1 && cum[j] < kmAt) j++;
    const e = line[j][2];
    if (e !== undefined) pts.push([kmAt, e]);
  }
  if (pts.length < 2) return "";
  const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]), lo + 30);
  const X = (km: number) => ((km - s.fromKm) / Math.max(0.01, s.toKm - s.fromKm)) * W;
  const Y = (e: number) => H - 2 - ((e - lo) / (hi - lo)) * (H - 6);
  const path = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const red = s.steep
    .map((x) => `<rect x="${X(Math.max(x.fromKm, s.fromKm)).toFixed(1)}" y="0" width="${Math.max(2, X(Math.min(x.toKm, s.toKm)) - X(Math.max(x.fromKm, s.fromKm))).toFixed(1)}" height="${H}" fill="#d32f2f" opacity=".25"/>`)
    .join("");
  return `<svg class="elev" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Höhenprofil ${Math.round(lo)} bis ${Math.round(hi)} m">${red}
    <path d="${path}L${W},${H}L0,${H}Z" fill="#c5e1a5"/><path d="${path}" fill="none" stroke="#558b2f" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
    <div class="muted" style="font-size:12px">Höhe ${Math.round(lo)}–${Math.round(hi)} m${s.steep.length ? ` · <span class="warn">rot: steiler als ${S.plan.settings.steepPct} %</span>` : ""}</div>`;
}

/** Eine Zeile unter dem Schlafplatz: die nächsten offiziellen Plätze im Umkreis (tippen öffnet die Auswahl). */
function altHint(s: Stage): string {
  if (!s.end) return "";
  const radius = altRadiusFor(s);
  const near = officialNearStage(s, radius).filter((a) => !forbidden(a.poi));
  if (!near.length) return "";
  const top = near.slice(0, 3).map((a) => `${CAT_INFO[a.poi.cat].icon} ${km(a.km, 1)}`).join(" · ");
  return `<div class="muted click" data-move="${s.day}" style="font-size:13px;padding-left:22px">Alternativen im Umkreis ${radius} km: ${top}${near.length > 3 ? ` · +${near.length - 3}` : ""} ›</div>`;
}

function dayCard(d: DayPlan): string {
  const date = fmtDate(dateOfDay(d.day));
  if (d.type === "rest") return `<div class="card day rest"><b>Tag ${d.day}</b> <span class="muted">${date}</span> · Ruhetag 🏖️</div>`;
  const s = d.stage!;
  const done = S.plan.done.includes(s.day);
  return `<div class="card day ${done ? "done" : ""}" data-day="${s.day}">
    <div class="row between"><b>Tag ${s.day} <span class="muted">${date}</span></b><b>${km(s.km)}</b></div>
    <div class="muted">↗ ${s.up} Hm ↘ ${s.down} Hm · km ${Math.round(s.fromKm)}–${Math.round(s.toKm)}</div>
    <div>🌙 ${s.end ? `${CAT_INFO[s.end.cat].icon} ${esc(poiName(s.end))}${s.endOffKm > 0.3 ? ` <span class="muted">(${km(s.endOffKm, 1)} abseits)</span>` : ""}${waterLabel(s.end, S.index) ? ` <span class="muted">· 💧 ${esc(waterLabel(s.end, S.index))}</span>` : ""}${spotNote(s.end, S.index) ? ` <span class="muted">· ${esc(spotNote(s.end, S.index))}</span>` : ""}` : "Ziel"}</div>
    ${accessHtml(s)}
    ${reserveHtml(s)}
    ${altHint(s)}
    ${s.end && BOOKABLE.has(s.end.cat) ? `<div style="font-size:13px;padding-left:22px">${contactInline(s.end, esc)}</div>` : ""}
    ${s.lunch ? `<div>🍽️ Mittag: 🏊 ${esc(poiName(s.lunch))}</div>` : ""}
    ${elevationSvg(s)}
    ${s.warnings.map((w) => `<div class="warn">⚠ ${esc(w)}</div>`).join("")}
    <div class="row" style="margin-top:6px">${s.end ? `<button class="btn small secondary" data-spot="${s.day}">Schlafplatz zeigen</button>` : ""}
    <button class="btn small secondary" data-zoom="${s.day}">Etappe zeigen</button>
    ${accessOf(s.end)?.ok ? `<button class="btn small secondary" data-access="${s.day}">Zufahrt zeigen</button>` : ""}
    <button class="btn small secondary" data-gpx="${s.day}">Navi (GPX)</button>
    ${s.end ? `<button class="btn small secondary" data-move="${s.day}">Schlafplatz ändern</button>` : ""}</div>
  </div>`;
}

function bindPlanen() {
  panel().querySelectorAll<HTMLElement>("[data-region]").forEach((tr) =>
    tr.addEventListener("click", () => {
      const r = REGIONS.find((x) => x.id === tr.dataset.region)!;
      mv.fit(r.bbox);
    }),
  );
  $("#addMode")?.addEventListener("click", () => {
    S.addMode = !S.addMode;
    if (S.addMode) toast("Tippe auf die Karte, um Punkte zu setzen");
    render();
  });
  panel().querySelectorAll<HTMLElement>("[data-delwp]").forEach((b) =>
    b.addEventListener("click", () => {
      applyEdit(removePoint(currentEdit(), Number(b.dataset.delwp)));
    }),
  );
  $("#calcRoute")?.addEventListener("click", calcRoute);
  $("#profile")?.addEventListener("change", async (ev) => {
    S.plan.profile = (ev.target as HTMLSelectElement).value as RouteProfile;
    await savePlan(S.plan);
    if (S.plan.waypoints.length >= 2) await calcRoute();
    else render();
  });
  $("#layersFold")?.addEventListener("toggle", (e) => { S.layersOpen = (e.target as HTMLDetailsElement).open; });
  $("#cycleLayer")?.addEventListener("click", async () => {
    S.cycle = !S.cycle;
    mv.setCycleRoutes(S.cycle);
    await save("cycleLayer", S.cycle);
    render();
  });
  $("#importGpx")?.addEventListener("click", async () => {
    const text = await pickFile(".gpx,application/gpx+xml,application/xml,text/xml,*/*");
    if (text) await importGpxText(text);
  });
  $("#toggleAll")?.addEventListener("click", () => { S.showAllPois = !S.showAllPois; updateMap(); render(); });
  $("#resetRoute")?.addEventListener("click", async () => {
    const before = S.plan;
    S.plan = { ...S.plan, line: [], waypoints: [], cuts: undefined, legFixed: undefined, pinned: [], done: [] };
    await savePlan(S.plan);
    recompute();
    render();
    toastUndoPlan("Route gelöscht", before);
  });
  const num = (id: string) => Number(($(`#${id}`) as HTMLInputElement).value);
  ["sDays", "sMin", "sMax", "sTarget", "sRest", "sMaxUp", "sSteep"].forEach((id) =>
    $(`#${id}`)?.addEventListener("change", async () => {
      const st = S.plan.settings;
      if ($("#sDays")) st.days = Math.min(60, Math.max(1, Math.round(num("sDays")) || st.days));
      st.minKm = Math.min(150, Math.max(5, num("sMin") || st.minKm));
      st.maxKm = Math.max(st.minKm, num("sMax") || st.maxKm);
      st.targetKm = Math.min(st.maxKm, Math.max(st.minKm, num("sTarget") || st.targetKm));
      st.restAfter = Math.min(10, Math.max(0, Math.round(num("sRest")) || 0));
      st.maxUp = Math.max(50, num("sMaxUp") || st.maxUp);
      st.steepPct = Math.min(20, Math.max(2, num("sSteep") || st.steepPct));
      await savePlan(S.plan);
      recompute();
      render();
    }),
  );
  $("#startDate")?.addEventListener("change", async (e) => {
    const v = (e.target as HTMLInputElement).value;
    // Start verschieben: Reisedauer bleibt gleich, das Enddatum wandert mit
    const len = tripDays(S.plan);
    S.plan = syncTripDates({ ...S.plan, startDate: v || undefined, endDate: isIsoDate(v) ? addDays(v, len - 1) : undefined, settings: { ...S.plan.settings, days: len } });
    await savePlan(S.plan);
    recompute();
    render();
  });
  $("#endDate")?.addEventListener("change", async (e) => {
    const v = (e.target as HTMLInputElement).value;
    if (!isIsoDate(v) || !isIsoDate(S.plan.startDate)) return render();
    if (daysInclusive(S.plan.startDate, v) < 1) toast("Das Ende liegt vor dem Start");
    S.plan = syncTripDates({ ...S.plan, endDate: v });
    await savePlan(S.plan);
    recompute();
    render();
  });
  $("#unpin")?.addEventListener("click", async () => { S.plan.pinned = []; await savePlan(S.plan); recompute(); render(); });
  $("#sharePlan")?.addEventListener("click", () =>
    shareFile("radtour-plan.json", exportPlanFile(S.plan, { checks: S.checks }), "application/json", "Tourplan teilen"),
  );
  $("#importPlan")?.addEventListener("click", async () => {
    const text = await pickFile(".json,application/json,*/*");
    if (text) await importPlanText(text);
  });
  panel().querySelectorAll<HTMLElement>("[data-zoom]").forEach((b) =>
    b.addEventListener("click", () => {
      const s = S.stages.find((x) => x.day === Number(b.dataset.zoom))!;
      zoomStage(s);
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-spot]").forEach((b) =>
    b.addEventListener("click", () => {
      const end = S.stages.find((x) => x.day === Number(b.dataset.spot))?.end;
      if (end) mv.map.flyTo({ center: [end.lon, end.lat], zoom: 14 });
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-access]").forEach((b) =>
    b.addEventListener("click", () => {
      const s = S.stages.find((x) => x.day === Number(b.dataset.access)), a = accessOf(s?.end);
      if (s?.end && a?.ok) mv.fit(bboxOf([...a.line, [s.end.lon, s.end.lat]]));
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-gpx]").forEach((b) =>
    b.addEventListener("click", () => exportStage(S.stages.find((x) => x.day === Number(b.dataset.gpx))!)),
  );
  panel().querySelectorAll<HTMLElement>("[data-move]").forEach((b) =>
    b.addEventListener("click", () => moveStageEnd(Number(b.dataset.move))),
  );
}

function zoomStage(s: Stage) {
  const i0 = S.cum.findIndex((c) => c >= s.fromKm);
  let i1 = S.cum.findIndex((c) => c >= s.toKm);
  if (i1 < 0) i1 = S.cum.length - 1;
  // Schlafplatz und Zufahrt gehören zur Etappe, auch wenn sie weit neben der Route liegen
  const a = accessOf(s.end);
  const extra: LonLat[] = [...(a?.ok ? a.line : []), ...(s.end ? [[s.end.lon, s.end.lat] as LonLat] : [])];
  mv.fit(bboxOf([...S.plan.line.slice(Math.max(0, i0), i1 + 1), ...extra]));
}

// ---------- Route bearbeiten (wie Komoot: ziehen, einfügen, löschen) ----------
const currentEdit = (): Editable => fromPlan(S.plan.waypoints, S.plan.line, S.plan.cuts, S.plan.legFixed);

/**
 * Übernimmt eine Änderung: berechnet nur die betroffenen Abschnitte neu (abschnittsweise,
 * damit lange Touren nicht am Server-Zeitlimit scheitern) und speichert. Bei Fehlern bleibt
 * die alte Route.
 */
async function applyEdit(e: Editable, opts: { fit?: boolean } = {}) {
  if (S.routing) { toast("Route wird noch berechnet …"); updateMap(); return; }
  const pend = pendingLegs(e);
  const profile = S.plan.profile ?? "familie";
  try {
    for (let k = 0; k < pend.length; k++) {
      const i = pend[k];
      S.routing = pend.length > 1 ? `Berechne Abschnitt ${k + 1}/${pend.length} …` : "Berechne …";
      if (S.tab === "planen") render();
      e.legs[i].line = await brouterRoute([e.waypoints[i], e.waypoints[i + 1]], profile);
    }
  } catch (err) {
    S.routing = "";
    toast(`Routing fehlgeschlagen: ${(err as Error).message}. Internet da?`, 4000);
    updateMap();
    render();
    return;
  }
  S.routing = "";
  const { line, cuts, fixed } = assemble(e);
  S.plan = { ...S.plan, waypoints: e.waypoints, line: e.legs.length ? line : [], cuts, legFixed: fixed };
  await savePlan(S.plan);
  recompute();
  if (opts.fit && line.length > 1) mv.fit(bboxOf(line));
  render();
}

/** „Neu berechnen“: alle gerouteten Abschnitte mit dem aktuellen Profil (feste GPX-Stücke bleiben). */
async function calcRoute() {
  if (S.plan.waypoints.length < 2) return;
  S.addMode = false;
  await applyEdit(markRoutedDirty(currentEdit()), { fit: true });
}

function waypointMenu(i: number) {
  const n = S.plan.waypoints.length;
  const name = i === 0 ? "Start" : i === n - 1 ? "Ziel" : `Zwischenpunkt ${i}`;
  openSheet(
    `<h3>${name}</h3><p class="muted">Ziehen verschiebt den Punkt, die Route wird dann neu berechnet.</p>
    <div class="row"><button class="btn danger" id="wpDel">Punkt löschen</button></div>`,
    (el) => el.querySelector("#wpDel")!.addEventListener("click", () => { closeSheet(); applyEdit(removePoint(currentEdit(), i)); }),
  );
}

/** Legt einen Platz als Schlafplatz für die Etappe fest (ersetzt die bisherige Fixierung dieses Tages). */
async function pickStageEnd(s: Stage, id: number) {
  S.plan.pinned = S.plan.pinned.filter((p) => p !== s.end!.id);
  S.plan.pinned = S.plan.pinned.filter((p) => {
    const rp = S.routePois.find((r) => r.poi.id === p);
    return !rp || rp.alongKm <= s.fromKm || rp.alongKm >= s.toKm + 15;
  });
  S.plan.pinned.push(id);
  rememberPins();
  S.extraPois = [];
  await savePlan(S.plan);
  closeSheet();
  recompute();
  render();
}

/** Kurzer Hinweis zur Verlässlichkeit eines offiziellen Platzes (eine Zeile). */
function officialNote(p: Poi): string {
  if (p.x.chk === "w") return "❗ widersprüchlich";
  if (p.x.chk === "lim") return "⚠ eingeschränkt";
  if (p.x.chk && p.cat === "vindskydd") return ["✅ online geprüft", p.x.cap ? `${p.x.cap} Pers.` : "", p.x.chkfee ? "Gebühr" : ""].filter(Boolean).join(" · ");
  if (p.cat === "vindskydd") return p.x.neu ? "🟡 nur Behörde" : p.x.ver ? "✅ bestätigt" : "⚪ nur OSM";
  if (p.cat === "camping") return tentInfo(p) === "ja" ? "Zelte erlaubt" : "Zelte nicht eingetragen";
  if (p.x.boat) return "✅ offiziell · Gebühr · ⚠ Zufahrt unsicher";
  if (p.cat === "lager") {
    const src = p.x.off ? "✅ offiziell" : p.x.neu ? "🟡 nur Behörde" : p.x.ver ? "✅ bestätigt" : "";
    return [src, p.x.fee && p.x.fee !== "no" ? "Gebühr" : ""].filter(Boolean).join(" · ");
  }
  return "";
}

const ALT_RADII = [3, 5, 10];

function officialNearStage(s: Stage, radius: number) {
  if (!s.end) return [];
  const end = s.end;
  // Doppelte OSM-Einträge desselben Platzes (Punkt + Fläche) nicht als Alternative zeigen
  return officialAround(S.index, [end.lon, end.lat], radius, S.plan.line, S.cum, end.id, s.toKm)
    .filter((a) => !(a.poi.cat === end.cat && a.km < 0.15));
}

/** Darf der Platz nicht genutzt werden, liegt der nächste offizielle oft weiter weg. */
const altRadiusFor = (s: Stage) => (s.end && forbidden(s.end) ? 10 : S.altRadius);

function moveStageEnd(day: number, radiusKm?: number) {
  const s = S.stages.find((x) => x.day === day);
  if (!s || !s.end) return;
  const alts = alternativesNear(S.routePois, s.toKm, 15, S.plan.settings.sleepCorridorKm);
  const radius = radiusKm ?? altRadiusFor(s);
  const near = officialNearStage(s, radius).filter((a) => !forbidden(a.poi));
  const stageLen = (alongKm: number, offKm: number) => alongKm - s.fromKm + offKm;
  const officialList = near.length
    ? near.map((a) => {
        const canPick = a.offKm <= PIN_MAX_OFF_KM && a.alongKm > s.fromKm + 1;
        const note = officialNote(a.poi);
        return `<div class="list-item click" data-info="${a.poi.id}"><span class="ico">${CAT_INFO[a.poi.cat].icon}</span>
        <div class="main"><b>${esc(poiName(a.poi))}</b><div class="muted">${esc(CAT_INFO[a.poi.cat].label)}${note ? ` · ${esc(note)}` : ""}</div>
        <div class="muted">${km(a.km, 1)} vom geplanten Platz · ${km(a.offKm, 1)} abseits der Route${canPick ? ` · Etappe ${km(stageLen(a.alongKm, a.offKm))}` : ""}</div>
        ${sleepVerdict(a.poi)?.level === "warn" ? reserveLine(a.poi, false) : ""}</div>
        ${canPick ? `<button class="btn small" data-pick="${a.poi.id}">Nehmen</button>` : ""}</div>`;
      }).join("")
    : `<p class="muted">Kein offizieller Zeltplatz, Vindskydd oder Campingplatz im Umkreis von ${radius} km.</p>`;
  openSheet(
    `<h3>Schlafplatz für Tag ${day}</h3><p class="muted">Aktuell: ${CAT_INFO[s.end.cat].icon} ${esc(poiName(s.end))}.</p>
    <h4>Offizielle Plätze im Umkreis</h4>
    <p class="muted">Zeltplätze, Vindskydd, Campingplätze und Hütten rund um den geplanten Platz, auch abseits der Route. Entfernungen in Luftlinie; den fahrbaren Weg dorthin berechnet die App nach „Nehmen“ (Zufahrt, braucht Internet).</p>
    <div class="row">${ALT_RADII.map((r) => `<button class="btn small ${r === radius ? "" : "secondary"}" data-radius="${r}">${r} km</button>`).join("")}
    ${near.length ? `<button class="btn small secondary" id="altMap">Auf der Karte zeigen</button>` : ""}</div>
    ${officialList}
    <h4>Entlang der Route (±15 km)</h4>
    ${alts
      .map((a) => {
        return `<div class="list-item click" data-pick="${a.poi.id}"><span class="ico">${CAT_INFO[a.poi.cat].icon}</span>
        <div class="main"><b>${esc(poiName(a.poi))}</b><div class="muted">${esc(CAT_INFO[a.poi.cat].label)} · ${km(a.offKm, 1)} abseits</div></div>
        <span class="dist">${km(stageLen(a.alongKm, a.offKm))}</span></div>`;
      })
      .join("")}`,
    (el) => {
      el.querySelectorAll<HTMLElement>("[data-pick]").forEach((it) =>
        it.addEventListener("click", (ev) => {
          ev.stopPropagation();
          pickStageEnd(s, Number(it.dataset.pick));
        }),
      );
      el.querySelectorAll<HTMLElement>("[data-info]").forEach((it) =>
        it.addEventListener("click", () => {
          const a = near.find((x) => x.poi.id === Number(it.dataset.info));
          if (!a) return;
          const canPick = a.offKm <= PIN_MAX_OFF_KM && a.alongKm > s.fromKm + 1;
          showPoi(a.poi, canPick ? { label: `Als Schlafplatz für Tag ${day} nehmen`, onPick: () => pickStageEnd(s, a.poi.id) } : undefined);
        }),
      );
      el.querySelectorAll<HTMLElement>("[data-radius]").forEach((b) =>
        b.addEventListener("click", () => {
          S.altRadius = Number(b.dataset.radius);
          save("altRadius", S.altRadius);
          moveStageEnd(day, S.altRadius);
        }),
      );
      el.querySelector("#altMap")?.addEventListener("click", () => {
        S.extraPois = near.map((a) => a.poi);
        updateMap();
        const pts = [s.end!, ...S.extraPois];
        const lons = pts.map((p) => p.lon), lats = pts.map((p) => p.lat);
        mv.fit([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]);
        closeSheet();
      });
    },
  );
}

// ---------- Unterwegs ----------
/** Kleinkram nur zeigen, wenn er wirklich am Weg liegt */
const MINOR = new Set<Cat>(["spielplatz", "wc", "wasser", "supermarkt"]);

function renderUnterwegs(): string {
  if (S.plan.line.length < 2) return `<div class="card">Noch keine Route. Plane sie unter <b>Planen</b> oder importiere einen Plan.</div>${bailoutHtml()}`;
  const cur = currentAlong();
  const along = cur && cur.off < 5 ? cur.along : todayStage()?.fromKm ?? 0;
  const ahead = S.routePois.filter((r) => r.alongKm > along - 0.2);
  const nextBad = ahead.find((r) => r.poi.cat === "badplats");
  const stage = todayStage();
  let html = "";

  html += `<div class="card hero">${
    nextBad
      ? `<div class="muted">Nächste Badestelle</div><div class="big">${km(nextBad.alongKm - along + nextBad.offKm, 1)}</div><div>🏊 ${esc(poiName(nextBad.poi))}</div>`
      : `<div>Keine Badestelle mehr auf der Route.</div>`
  }
  ${!S.pos ? `<p class="muted">Kein GPS: Entfernungen ab Etappenstart.</p>` : cur && cur.off >= 5 ? `<p class="warn">Du bist ${km(cur.off, 1)} von der Route entfernt.</p>` : ""}
  </div>`;

  if (stage) {
    const rest = Math.max(0, stage.toKm - along);
    html += `<div class="card"><div class="row between"><b>Heute: Tag ${stage.day}</b><span>${km(rest, 1)} bis zum Ziel</span></div>
      <div>🌙 ${stage.end ? esc(poiName(stage.end)) : "Ziel"} · ↗ ${stage.up} Hm</div>
      ${accessHtml(stage)}
      ${stage.lunch ? `<div>🍽️ Mittag: ${esc(poiName(stage.lunch))}</div>` : ""}
      <div id="weatherBox">${weatherHtml(stage, along)}</div>
      <div class="row" style="margin-top:8px"><button class="btn" id="osmand">In OsmAnd/Organic Maps öffnen</button>
      <button class="btn secondary" id="doneStage">${S.plan.done.includes(stage.day) ? "Erledigt ✓" : "Etappe erledigt"}</button></div></div>`;
  }

  html += sleepSuggestHtml(cur, along, stage);
  html += fakeGpsHtml();

  html += `<h2>Was kommt als Nächstes</h2>${catChips(S.nextCats, ["badplats", "spielplatz", "wasser", "wc", "supermarkt", "vindskydd", "lager", "zeltplatz", "camping", "stf", "radladen", "gas", "apotek", "bahnhof"], "next")}
    <div class="card">${
      ahead
        .filter((r) => S.nextCats.has(r.poi.cat) && r.alongKm - along < 80 && r.offKm <= (MINOR.has(r.poi.cat) ? 1 : 3))
        .slice(0, 40)
        .map(
          (r) => `<div class="list-item click" data-poi="${r.poi.id}"><span class="ico">${CAT_INFO[r.poi.cat].icon}</span>
          <div class="main"><b>${esc(poiName(r.poi))}</b><div class="muted">${esc(CAT_INFO[r.poi.cat].label)}${r.offKm > 0.3 ? ` · ${km(r.offKm, 1)} abseits` : ""}${r.poi.x.oh ? ` · ${esc(r.poi.x.oh)}` : ""}</div></div>
          <span class="dist">${km(Math.max(0, r.alongKm - along), 1)}</span></div>`,
        )
        .join("") || `<p class="muted">Nichts in den nächsten 80 km.</p>`
    }</div>`;
  html += bailoutHtml();
  return html;
}

const SLEEP_CATS = new Set(Object.keys(CAT_INFO).filter((c) => CAT_INFO[c as Cat].sleep) as Cat[]);

function sleepSuggestHtml(cur: { along: number; off: number } | null, along: number, stage: Stage | null): string {
  if (!S.pos) return `<div class="card"><b>🌙 Schlafplatz-Vorschläge</b><p class="muted">Sobald eine GPS-Position da ist, schlage ich passende Plätze nach Uhrzeit und gefahrenen Kilometern vor. Zum Testen: Fake-GPS unten.</p></div>`;
  const now = nowTime();
  const done = kmToday(along, stage);
  const b = budgetFor({ now, kmToday: done }, S.plan.settings);
  const cands: Candidate[] = [];
  const onRoute = !!cur && cur.off < 5 && S.plan.line.length > 1;
  if (onRoute) {
    const i0 = indexAtKm(S.cum, along);
    for (const r of S.routePois) {
      if (!SLEEP_CATS.has(r.poi.cat) || forbidden(r.poi) || r.alongKm <= along || !inReach(r.poi, r.offKm, S.plan.settings.sleepCorridorKm)) continue;
      cands.push({ poi: r.poi, distKm: r.alongKm - along + r.offKm, up: climb(S.plan.line, i0, indexAtKm(S.cum, r.alongKm)).up, offKm: r.offKm });
    }
  } else if (S.index) {
    for (const n of S.index.nearest(S.pos, SLEEP_CATS, 40, 60)) if (!forbidden(n.poi)) cands.push({ poi: n.poi, distKm: n.km * 1.3, up: 0, offKm: 0 });
  }
  const list = rankSleep(cands, b, S.index, S.plan.settings.hmPerKm);
  const clock = now.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return `<div class="card"><b>🌙 Schlafplatz-Vorschläge</b> <span class="muted">${S.fake.on ? "🧪 Test · " : ""}${clock} Uhr · ${Math.round(done)} km heute</span>
    <p class="muted">${esc(b.hint)}${onRoute ? "" : " (Abseits der Route: Luftlinie × 1,3 geschätzt.)"}</p>
    ${
      list
        .map(
          (r) => `<div class="list-item click" data-poi="${r.poi.id}"><span class="ico">${CAT_INFO[r.poi.cat].icon}</span>
          <div class="main"><b>${esc(poiName(r.poi))}</b><div class="muted">${esc(CAT_INFO[r.poi.cat].label)}${r.water ? ` · 💧 ${esc(r.water)}` : ""}${spotNote(r.poi, S.index) ? ` · ${esc(spotNote(r.poi, S.index))}` : ""}${r.up ? ` · ↗ ${r.up} Hm` : ""}${r.offKm > 0.3 ? ` · ${km(r.offKm, 1)} abseits` : ""}${r.note ? ` · ${esc(r.note)}` : ""}</div></div>
          <span class="dist">${km(r.distKm, 1)}</span></div>`,
        )
        .join("") || `<p class="muted">Kein Schlafplatz in Reichweite gefunden.</p>`
    }</div>`;
}

function fakeGpsHtml(): string {
  const f = S.fake;
  return `<details class="card"${f.on ? " open" : ""}><summary><b>🧪 Test: Fake-GPS</b></summary>
    <label class="row"><input type="checkbox" id="fakeOn"${f.on ? " checked" : ""}> Test-Modus an (echtes GPS wird ignoriert)</label>
    ${
      f.on
        ? `<div class="row" style="margin-top:6px"><button class="btn small" id="fakePick">${f.picking ? "Tippe auf die Karte …" : "Position auf Karte setzen"}</button>
        <button class="btn small secondary" id="fakeStart">Auf Etappenstart</button></div>
        <div class="row" style="margin-top:6px"><label>Uhrzeit <input type="time" id="fakeTime" value="${f.time}"></label>
        <label>km heute <input type="number" id="fakeKm" min="0" max="120" value="${f.km}" style="width:5em"></label></div>`
        : `<p class="muted">Setzt Position, Uhrzeit und gefahrene km von Hand, um die Vorschläge zu prüfen.</p>`
    }</details>`;
}

function weatherHtml(stage: Stage, along: number): string {
  const w = S.weather;
  if (!w) return `<p class="muted">${S.online ? "Wetter wird geladen …" : "Wetter nur mit Internet."}</p>`;
  const today = new Date();
  const hrs = w.hours.filter((h) => h.time.toDateString() === today.toDateString() && h.time.getHours() >= 9 && h.time.getHours() <= 16);
  const tomorrow = new Date(today.getTime() + 86400000);
  const hrsT = w.hours.filter((h) => h.time.toDateString() === tomorrow.toDateString() && h.time.getHours() >= 9 && h.time.getHours() <= 16);
  const sum = (arr: WeatherHour[], label: string, fromKm: number, plannedKm: number) => {
    if (!arr.length) return "";
    const ws = arr.reduce((a, h) => a + h.wind, 0) / arr.length;
    // Vektor-Mittel der Windrichtung
    const vx = arr.reduce((a, h) => a + Math.sin((h.windFrom * Math.PI) / 180), 0);
    const vy = arr.reduce((a, h) => a + Math.cos((h.windFrom * Math.PI) / 180), 0);
    const wd = ((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360;
    const rain = arr.reduce((a, h) => a + h.precip, 0);
    const temp = Math.max(...arr.map((h) => h.temp ?? -99));
    const hw = headwind(S.plan.line, S.cum, fromKm, fromKm + plannedKm, wd, ws);
    const feas = feasibleKm(plannedKm, hw);
    return `<div style="margin-top:6px"><b>${label}</b>: ${temp > -99 ? `${Math.round(temp)} °C · ` : ""}Wind ${ws.toFixed(1)} m/s aus ${windDirName(wd)} · Regen ${rain.toFixed(1)} mm<br>
      ${hw > 1 ? `<span class="warn">Gegenwind ${hw.toFixed(1)} m/s: eher ${km(feas)} statt ${km(plannedKm)} planen.</span>` : hw < -1 ? `Rückenwind ${(-hw).toFixed(1)} m/s 👍` : "Kaum Gegenwind."}</div>`;
  };
  const next = S.stages.find((s) => s.day === stage.day + 1);
  const fire = w.fire?.find((f) => f.date === today.toISOString().slice(0, 10)) ?? w.fire?.[0];
  const fireTxt = fire && fire.idx !== undefined && fire.idx >= 0
    ? ["", "sehr gering", "gering", "mäßig", "hoch", "sehr hoch", "extrem hoch"][Math.round(fire.idx)] ?? String(fire.idx)
    : null;
  return (
    sum(hrs, "Heute", along, Math.max(1, stage.toKm - along)) +
    (next ? sum(hrsT, "Morgen", next.fromKm, next.km) : "") +
    (fireTxt ? `<div style="margin-top:6px">🔥 Brandrisiko (SMHI): <b>${fireTxt}</b>${fire!.idx! >= 4 ? ` <span class="warn">Eldningsförbud wahrscheinlich, Gaskocher nutzen.</span>` : ""}</div>` : "") +
    `<div class="muted">Feuerverbot gilt je Län: <a href="https://www.msb.se/sv/amnesomraden/skydd-mot-olyckor-och-farliga-amnen/naturolyckor-och-klimat/skogsbrand/brandrisk-och-eldningsforbud/" target="_blank">Infos MSB/Länsstyrelse</a> · Stand ${esc(w.at)}</div>`
  );
}

async function refreshWeather() {
  const ref = S.pos ?? (todayStage()?.end ? ([todayStage()!.end!.lon, todayStage()!.end!.lat] as LonLat) : S.plan.line[0]);
  if (!ref || !S.online) return;
  try {
    const [hours, fire] = await Promise.all([smhiForecast(ref[0], ref[1]), smhiFireRisk(ref[0], ref[1]).catch(() => undefined)]);
    S.weather = { at: new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }), hours, fire };
    await save("weather", { ...S.weather, hours: hours.map((h) => ({ ...h, time: h.time.toISOString() })) });
    if (S.tab === "unterwegs") render();
  } catch {
    /* offline oder SMHI nicht erreichbar: alten Stand behalten */
  }
}

const RULES_BY_REGION: Record<string, string[]> = {
  skane: ["skanetrafiken", "oresundstag"], halland: ["hallandstrafiken", "oresundstag", "vasttrafik"],
  bohuslan: ["vasttrafik"], vastergotland: ["vasttrafik", "jlt"], smaland: ["kalmar", "kronoberg", "jlt"],
  blekinge: ["blekingetrafiken", "oresundstag"], ostergotland: ["ostgotatrafiken", "sormland", "malartag"],
  malardalen: ["sl", "ul", "malartag"], varmland: ["varmland", "vasttrafik"], dalarna: ["dalatrafik"], gotland: [],
};
type Rule = (typeof transportRules)[number];
const TRAILER_TXT: Record<string, string> = { yes: "Anhänger erlaubt", limited: "Anhänger eingeschränkt", no: "Anhänger nicht erlaubt", unknown: "Anhänger: keine Angabe, eher nicht" };

function rulesFor(pt: LonLat | null): Rule[] {
  if (!pt) return [];
  const ids = new Set<string>();
  for (const r of REGIONS) {
    if (pt[0] >= r.bbox[0] && pt[0] <= r.bbox[2] && pt[1] >= r.bbox[1] && pt[1] <= r.bbox[3]) (RULES_BY_REGION[r.id] ?? []).forEach((i) => ids.add(i));
  }
  return (transportRules as Rule[]).filter((r) => ids.has(r.id));
}

function bailoutHtml(): string {
  const ref = S.pos ?? (S.plan.line.length ? S.plan.line[0] : null);
  const stations = ref && S.index ? S.index.nearest(ref, new Set<Cat>(["bahnhof"]), 60, 3) : [];
  const rules = rulesFor(ref);
  return `<h2>Abbruch-Plan (Bail-out)</h2><div class="card">
    ${stations.length ? stations.map((s) => `<div class="list-item click" data-poi="${s.poi.id}"><span class="ico">🚆</span><div class="main"><b>${esc(poiName(s.poi))}</b><div class="muted">${esc(s.poi.x.op ?? "")}</div></div><span class="dist">${km(s.km, 1)}</span></div>`).join("") : `<p class="muted">${ref ? "Kein Bahnhof im Umkreis von 60 km." : "Position unbekannt."}</p>`}
    ${rules.map((r) => `<details><summary><b>${esc(r.name)}</b>: ${esc(TRAILER_TXT[r.trailer] ?? r.trailer)}</summary><p>🚲 ${esc(r.bikesNote)}</p><p>🛺 ${esc(r.trailerNote)}</p>${r.cost ? `<p>💶 ${esc(r.cost)}</p>` : ""}${r.restrictions ? `<p>⏱ ${esc(r.restrictions)}</p>` : ""}<p class="muted"><a href="${esc(r.sourceUrl)}" target="_blank">Quelle</a>, Stand ${esc(r.checkedDate)}</p></details>`).join("")}
    <p><b>Mit Anhänger:</b> Kein Verkehrsverbund erlaubt Kinderanhänger ausdrücklich. Realistisch: Großraumtaxi („storbil“) über die örtliche Taxizentrale bestellen, Anhänger und Kleinkind damit, die anderen mit Rad und Zug.</p>
  </div>`;
}

function bindUnterwegs() {
  panel().querySelectorAll<HTMLElement>("[data-next]").forEach((b) =>
    b.addEventListener("click", () => {
      const c = b.dataset.next as Cat;
      S.nextCats.has(c) ? S.nextCats.delete(c) : S.nextCats.add(c);
      save("nextCats", [...S.nextCats]);
      mv?.setVisibleCats(mapCats());
      render();
    }),
  );
  bindPoiClicks();
  $("#fakeOn")?.addEventListener("change", (ev) => {
    S.fake.on = (ev.target as HTMLInputElement).checked;
    S.fake.picking = false;
    if (S.fake.on && !S.pos) S.pos = S.plan.line[0] ?? null;
    mv.setPickMode(false);
    mv.setPosition(S.pos);
    render();
  });
  $("#fakePick")?.addEventListener("click", () => {
    S.fake.picking = !S.fake.picking;
    mv.setPickMode(S.fake.picking);
    if (S.fake.picking) toast("Tippe auf die Karte, wo du gerade bist");
    render();
  });
  $("#fakeStart")?.addEventListener("click", () => {
    const s = todayStage();
    const i = s ? indexAtKm(S.cum, s.fromKm) : 0;
    S.pos = (S.plan.line[i] ?? S.plan.line[0] ?? null) as LonLat | null;
    S.fake.km = 0;
    mv.setPosition(S.pos);
    render();
  });
  $("#fakeTime")?.addEventListener("change", (ev) => { S.fake.time = (ev.target as HTMLInputElement).value || "14:00"; render(); });
  $("#fakeKm")?.addEventListener("change", (ev) => { S.fake.km = Math.max(0, Number((ev.target as HTMLInputElement).value) || 0); render(); });
  $("#osmand")?.addEventListener("click", () => {
    const s = todayStage();
    if (s) exportStage(s);
  });
  $("#doneStage")?.addEventListener("click", async () => {
    const s = todayStage();
    if (!s) return;
    S.plan.done = S.plan.done.includes(s.day) ? S.plan.done.filter((d) => d !== s.day) : [...S.plan.done, s.day];
    await savePlan(S.plan);
    render();
  });
}

function bindPoiClicks() {
  panel().querySelectorAll<HTMLElement>("[data-poi]").forEach((it) =>
    it.addEventListener("click", () => {
      const p = S.index?.all[Number(it.dataset.poi)];
      if (p) showPoi(p);
    }),
  );
}

const SHELTER_TYPES: Record<string, string> = {
  lean_to: "Windschutzhütte (Vindskydd)", basic_hut: "Einfache Hütte", weather_shelter: "Wetterschutz",
  picnic_shelter: "Picknickdach", pavilion: "Pavillon",
};

const HIDDEN_EXTRAS = new Set(["ver", "vsrc", "neu", "off", "boat", "chk", "chknote", "chkfee", "chksrc", "lim", "nk", "cap"]);
/** Bei buchbaren Plätzen stehen diese Angaben im Block „Buchen & Kontakt“. */
const CONTACT_KEYS = new Set(["web", "tel", "em", "book"]);

/** Hinweis, ob ein Vindskydd von einer zweiten Quelle bestätigt ist. */
/** Ergebnis der Online-Prüfung (Naturkartan, Naturvårdsverket) als Absatz. */
function checkHtml(p: Poi): string {
  if (!p.x.chk) return "";
  const src = p.x.chksrc ? ` <a href="${esc(p.x.chksrc)}" target="_blank" rel="noopener">Beschreibung des Anbieters</a>` : "";
  const head = p.x.chk === "w" ? `<p class="warn">❗ <b>Widersprüchlich:</b> ${esc(p.x.chknote || "Quellen passen nicht zusammen.")}${src}</p>`
    : p.x.chk === "lim" ? `<p class="warn">⚠ <b>Eingeschränkt:</b> ${esc(p.x.chknote || "Zufahrt oder Nutzung eingeschränkt.")}${src} Wird nicht automatisch eingeplant.</p>`
    : `<p>✅ <b>Online geprüft</b>${p.x.nk ? " (nur beim Anbieter verzeichnet, nicht in OpenStreetMap)" : ""}.${p.x.chknote ? " " + esc(p.x.chknote) : ""}${src}</p>`;
  const more = [p.x.cap ? `Platz für ${esc(p.x.cap)} Personen` : "", p.x.chkfee ? esc(p.x.chkfee) : ""].filter(Boolean).join(" · ");
  return head + (more ? `<p class="muted">${more}</p>` : "");
}

function verifyBadge(p: Poi): string {
  return verifyBadgeBase(p) + checkHtml(p);
}

function verifyBadgeBase(p: Poi): string {
  if (p.cat === "lager" || p.cat === "camping") {
    if (p.x.off) return `${p.x.boat ? `<p class="warn"><b>⚠ Zufahrt unsicher:</b> Der Betreiber nennt nur den Wasserweg. Laut Karte führen aber ein Waldweg und ein Pfad bis kurz vor den Platz. Vorher beim Betreiber nachfragen.</p>` : ""}<p>✅ <b>Offizieller Lagerplatz</b> (Fegen Outdoor). Übernachten nur mit Ticket.${p.x.boat || p.x.desc ? "" : " Nur einige dieser Plätze sind mit dem Rad erreichbar: Zufahrt vorher prüfen."}</p>`;
    if (p.x.neu) return `<p>🟡 <b>Offizieller Zeltplatz laut ${esc(p.x.vsrc || "Behörde")}</b>, nicht in OpenStreetMap. Lage kann ungenau sein, Regeln vor Ort beachten.</p>`;
    if (p.x.ver) return `<p>✅ <b>Auch bei ${esc(p.x.vsrc || (p.x.ver === "nv" ? "Naturvårdsverket" : "Kommune"))} verzeichnet</b> (zweite, unabhängige Quelle).</p>`;
    return "";
  }
  if (p.cat !== "vindskydd") return "";
  if (p.x.neu)
    return `<p>🟡 <b>Nur bei ${esc(p.x.vsrc || "einer Behörde")} verzeichnet</b>, nicht in OpenStreetMap. Lage kann ungenau sein.</p>`;
  if (p.x.ver)
    return `<p>✅ <b>Bestätigt</b> durch ${esc(p.x.vsrc || (p.x.ver === "nv" ? "Naturvårdsverket" : "Kommune"))} (zweite, unabhängige Quelle).</p>`;
  return `<p>⚪ <b>Nur OpenStreetMap</b>, keine zweite Quelle gefunden. Vorher im Luftbild oder vor Ort prüfen.</p>`;
}

function showPoi(p: Poi, pick?: { label: string; onPick: () => void }) {
  const rows = p.cat === "zeltplatz" ? "" : Object.entries(p.x)
    .filter(([k]) => !HIDDEN_EXTRAS.has(k) && !(BOOKABLE.has(p.cat) && CONTACT_KEYS.has(k)))
    .map(([k, v]) => {
      const label = EXTRA_LABELS[k] ?? k;
      if (k === "typ") v = SHELTER_TYPES[v] ?? v;
      if (k === "hut") v = "vorhanden";
      const val = k === "web" ? `<a href="${esc(v)}" target="_blank">${esc(v)}</a>` : k === "tel" ? `<a href="tel:${esc(v.replace(/\s/g, ""))}">${esc(v)}</a>` : esc(v);
      return `<tr><th>${esc(label)}</th><td>${val}</td></tr>`;
    })
    .join("");
  const dist = S.pos ? ` · ${km(haversineKm(S.pos, [p.lon, p.lat]), 1)} Luftlinie` : "";
  let camp = "";
  const tent = tentInfo(p);
  if (tent === "nein") camp = `<p class="warn"><b>⛺ Zelte laut Karte nicht erlaubt</b> (Wohnmobil-/Wohnwagenplatz). Wird nicht als Schlafplatz eingeplant.</p>`;
  else if (tent === "unbekannt") camp = `<p class="muted">⛺ Ob Zelte erlaubt sind, ist nicht eingetragen. Meist ja – vor einem Ruhetag besser anfragen.</p>`;
  else if (tent === "ja" && p.cat === "camping") camp = `<p>⛺ Zelte erlaubt</p>`;
  if (p.cat === "zeltplatz") {
    const sc = Number(p.x.sc);
    const gras = p.x.gr === "Wiese/offenes Gras", wiese = p.x.gr?.startsWith("Wiese (");
    const [col, txt] = wiese ? ["#f9a825", "Wiese – bedingt"] : sc >= 75 ? ["#2e7d32", "gut"] : sc >= 60 ? ["#f9a825", "brauchbar"] : ["#ef6c00", "mäßig"];
    camp = `<p><b><span style="color:${col}">●</span> ${txt}</b> (Score ${esc(p.x.sc)}/100)</p><ul>
      <li>Untergrund: ${esc(p.x.gr)}</li>
      <li>Nächstes Gebäude: ${esc(p.x.hs)} m (Jedermannsrecht: außer Sicht von Häusern, Faustregel mind. 150–200 m)</li>
      <li>Neigung: ca. ${esc(p.x.sl)}°</li>
      <li>Weg/Zufahrt: ${esc(p.x.ac)} m</li>
      <li>${p.x.wa === "9999" ? "kein See/Fluss in der Nähe" : `Wasser: ${esc(p.x.wa)} m`}</li>
      ${p.x.ab ? `<li>${p.x.ab === "99" ? "kein Wasser, Bach oder Moor im Umkreis von 200 m" : `ca. ${esc(p.x.ab)} m über Wasser/Bach/Moor`}${p.x.wt && p.x.wt !== "9999" ? ` · Moor/Bach/Graben ${esc(p.x.wt)} m` : ""}</li>` : ""}
      ${wiese ? `<li>${esc(MEADOW_HINT)}</li>` : gras ? `<li>${esc(GRASS_HINT)}</li>` : ""}
      ${shelterNear(p, S.index) ? `<li>${esc(spotNote(p, S.index))}</li>` : ""}
      ${p.x.res ? `<li><b>${esc(RESERVE_HINT)}</b></li>` : ""}</ul>
      <p class="muted">Berechnet aus offenen Daten (Marktäcke Naturvårdsverket, Höhenmodell FABDEM, OpenStreetMap). Steine, Wurzeln, Hanglage im Kleinen, kleine Gräben und Privatgrund sieht die Analyse nicht – im Luftbild prüfen. Höchstens 1–2 Nächte, Abstand halten, nichts hinterlassen.</p>`;
  }
  const hint =
    p.cat === "unterstand"
      ? `<p class="muted">In OpenStreetMap ist hier nur ein Unterstand ohne genaue Art eingetragen (oft ein Picknickdach oder Wetterschutz). Ob man darin schlafen kann, ist unsicher.</p>`
      : verifyBadge(p);
  const sat = `https://www.google.com/maps/@?api=1&map_action=map&center=${p.lat},${p.lon}&zoom=19&basemap=satellite`;
  openSheet(
    `<h3>${CAT_INFO[p.cat].icon} ${esc(poiName(p))}</h3><p class="muted">${esc(CAT_INFO[p.cat].label)}${dist}</p>
    ${hint}
    ${reserveLine(p, false)}
    ${camp}
    ${contactHtml(p, esc)}
    ${p.cat === "zeltplatz" ? "" : rows ? `<table>${rows}</table>` : `<p class="muted">Keine weiteren Angaben in OpenStreetMap.</p>`}
    ${p.cat === "vindskydd" || p.cat === "unterstand" || p.cat === "huette" || p.cat === "zeltplatz" ? `<p><a href="${sat}" target="_blank">Luftbild ansehen (online)</a></p>` : ""}
    ${pick ? `<div class="row" style="margin-top:10px"><button class="btn" id="poiPick">${esc(pick.label)}</button></div>` : ""}
    <div class="row" style="margin-top:10px"><a class="btn" href="geo:${p.lat},${p.lon}?q=${p.lat},${p.lon}(${encodeURIComponent(poiName(p))})">Navigieren</a>
    <button class="btn secondary" id="poiZoom">Auf Karte</button>
    <button class="btn secondary" id="poiSat">Luftbild in der App</button></div>`,
    (el) => {
      el.querySelector("#poiPick")?.addEventListener("click", () => pick!.onPick());
      el.querySelector("#poiZoom")!.addEventListener("click", () => {
        mv.map.flyTo({ center: [p.lon, p.lat], zoom: 15 });
        closeSheet();
      });
      el.querySelector("#poiSat")!.addEventListener("click", async () => {
        await setSat(true);
        mv.map.flyTo({ center: [p.lon, p.lat], zoom: 17 });
        closeSheet();
      });
    },
  );
}

// ---------- Luftbild ----------
function satOptions(): SatOptions {
  if (S.esriKey) {
    return {
      tiles: `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=${encodeURIComponent(S.esriKey)}`,
      maxzoom: 19,
      attribution: "Esri, Maxar, Earthstar Geographics",
    };
  }
  return {
    tiles: "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg",
    maxzoom: 15,
    attribution: "Sentinel-2 cloudless 2016 by EOX IT Services GmbH (Copernicus Sentinel data 2016), CC BY 4.0",
  };
}

function applySat() {
  mv.setSatellite(S.sat ? satOptions() : null);
  $("#btnSat").classList.toggle("on", S.sat);
}

async function setSat(on: boolean) {
  if (on && !S.online) {
    toast("Luftbild braucht Internet");
    S.sat = false;
    applySat();
    return;
  }
  S.sat = on;
  applySat();
  await save("sat", on);
  if (on && !S.esriKey && !(await load("satHintShown", false))) {
    toast("Grobes Satellitenbild (10 m). Für scharfe Luftbilder Esri-Schlüssel in den Einstellungen eintragen.", 6000);
    await save("satHintShown", true);
  }
}

// ---------- Punkt prüfen (Wildcamping-Eignung) ----------
function setPickMode(on: boolean) {
  S.pickMode = on;
  if (on) S.addMode = false;
  mv.setPickMode(on);
  $("#btnPick").classList.toggle("on", on);
  $("#pickhint").hidden = !on;
}

const eigColor = (sc: number): [string, string, string] =>
  sc >= 75 ? ["#2e7d32", "grün", "gut"] : sc >= 60 ? ["#f9a825", "gelb", "brauchbar"] : ["#ef6c00", "orange", "mäßig"];
/** Wiesen höchstens gelb: nur bedingt geeignet. */
const spotColor = (sp: { score: number; cell: { ground: number; reserve: boolean } }): [string, string, string] =>
  sp.cell.reserve ? ["#f9a825", "gelb", "Schutzgebiet – Regeln prüfen"]
    : sp.cell.ground === MEADOW ? ["#f9a825", "gelb", "Wiese – bedingt"] : eigColor(sp.score);
const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })} km` : `${Math.round(m / 10) * 10} m`);
const RADII: [number, string][] = [[200, "200 m"], [500, "500 m"], [1000, "1 km"], [3000, "3 km"]];

function radiusChips() {
  return `<div class="chips">${RADII.map(([r, l]) => `<button class="chip ${S.eigRadius === r ? "on" : ""}" data-rad="${r}">${l}</button>`).join("")}</div>`;
}

async function checkPoint(center: LonLat) {
  setPickMode(false);
  const token = (S.check?.token ?? 0) + 1;
  S.check = { center, token };
  mv.setCheck({ center, radiusM: S.eigRadius, spots: [] });
  const head = `<h3>📍 Punkt prüfen</h3>${radiusChips()}`;
  const bindChips = (el: HTMLElement) =>
    el.querySelectorAll<HTMLElement>("[data-rad]").forEach((b) =>
      b.addEventListener("click", async () => {
        S.eigRadius = Number(b.dataset.rad);
        await save("eignungRadius", S.eigRadius);
        checkPoint(center);
      }),
    );
  const show = (html: string, bind?: (el: HTMLElement) => void) => {
    if (S.check?.token !== token) return;
    // closeSheet() würde die Prüfung löschen, daher Sheet direkt neu füllen
    const keep = S.check;
    openSheet(head + html, (el) => { bindChips(el); bind?.(el); });
    S.check = keep;
  };
  show(`<p class="muted">Prüfe …</p>`);
  const region = regionFor(center[0], center[1]);
  if (!region) return show(`<p class="warn">Dieser Punkt liegt außerhalb der Regionen mit Eignungskarte.</p>`);
  let res: ScanResult;
  try {
    res = scan(await loadGrid(region.id), center, S.eigRadius);
  } catch (e) {
    return show(`<p class="warn">${esc((e as Error).message)}</p>`);
  }
  if (S.check?.token !== token) return;
  const spots = res.spots;
  mv.setCheck({
    center, radiusM: S.eigRadius,
    spots: spots.map((sp, i) => ({ lon: sp.lon, lat: sp.lat, label: String(i + 1), color: spotColor(sp)[0] })),
  });
  const reserveHere = res.here.cell?.reserve ? `<p class="warn"><b>${esc(RESERVE_HINT)}</b></p>` : "";
  const here = reserveHere + (res.here.suitable && res.here.cell?.ground === MEADOW
    ? `<p><b>🟡 bedingt geeignet</b> – Wiese. Alle anderen Regeln sind erfüllt.</p><p>${esc(MEADOW_HINT)}</p>`
    : res.here.suitable
    ? `<p><b>✅ geeignet</b> – dieser Punkt erfüllt alle Regeln.</p>`
    : `<p><b>❌ nicht geeignet</b></p><ul>${res.here.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`);
  const list = spots.length
    ? spots.map((sp, i) => {
        const [col, , txt] = spotColor(sp);
        const name = `Schlafplatz ${i + 1}`;
        return `<div class="spot"><div class="hd" data-spot="${i}"><b>${i + 1}. <span style="color:${col}">●</span> ${txt}</b> (${sp.score}/100) · ${fmtM(sp.distM)} ${compass(sp.bearing)}</div>
          <ul>${sp.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
          <div class="row"><a class="btn small" href="geo:${sp.lat},${sp.lon}?q=${sp.lat},${sp.lon}(${encodeURIComponent(name)})">Navigieren</a>
          <button class="btn small secondary" data-sat="${i}">Luftbild</button></div></div>`;
      }).join("")
    : `<p class="muted">Keine geeignete Stelle im Umkreis. Größeren Radius wählen.</p>`;
  show(
    `${here}<h3>Beste Stellen im Umkreis</h3>
    <p class="muted">${res.suitableCount} von ${res.landCount} Landflächen-Rasterzellen im Umkreis sind geeignet.</p>${list}
    <p class="muted">Grundlage: Marktäcke Naturvårdsverket, Höhenmodell FABDEM (Copernicus ohne Bäume), OpenStreetMap; Raster 50 m. Steine, Wurzeln, Privatgrund und Verbotsschilder sieht die Analyse nicht – vor Ort prüfen. Höchstens 1–2 Nächte, Abstand halten.</p>`,
    (el) => {
      el.querySelectorAll<HTMLElement>("[data-spot]").forEach((h) =>
        h.addEventListener("click", () => {
          const sp = spots[Number(h.dataset.spot)];
          mv.map.flyTo({ center: [sp.lon, sp.lat], zoom: 16 });
        }),
      );
      el.querySelectorAll<HTMLElement>("[data-sat]").forEach((b) =>
        b.addEventListener("click", async () => {
          const sp = spots[Number(b.dataset.sat)];
          await setSat(true);
          mv.map.flyTo({ center: [sp.lon, sp.lat], zoom: S.esriKey ? 17 : 15 });
        }),
      );
    },
  );
}

// ---------- Listen ----------
function renderListen(): string {
  const groups = (title: string, list: CheckGroup[], withDue: boolean) => {
    const items = list.flatMap((g) => g.items);
    const doneCount = items.filter((i) => S.checks[i.id]).length + S.custom.filter((c) => S.checks[c.id] && list.some((g) => g.id === c.group)).length;
    const totalCount = items.length + S.custom.filter((c) => list.some((g) => g.id === c.group)).length;
    return `<h2>${title}</h2><div class="bar"><div style="width:${totalCount ? (doneCount / totalCount) * 100 : 0}%"></div></div>
      <p class="progress">${doneCount} von ${totalCount} erledigt</p>
      ${list
        .map(
          (g) => {
            const mine = S.custom.filter((c) => c.group === g.id);
            const n = g.items.length + mine.length;
            const d = g.items.filter((i) => S.checks[i.id]).length + mine.filter((c) => S.checks[c.id]).length;
            return `<div class="card"><h3 class="row between"><span>${esc(g.title)}</span><span class="count ${d === n ? "ok" : ""}">${d === n ? "✓ " : ""}${d}/${n}</span></h3>
          ${g.items
            .map((i) => {
              let due = "";
              if (withDue && i.dueDaysBefore && S.plan.startDate) {
                const d = new Date(S.plan.startDate + "T12:00:00");
                d.setDate(d.getDate() - i.dueDaysBefore);
                const late = !S.checks[i.id] && d < new Date();
                due = `<span class="${late ? "warn" : "muted"}"> · bis ${d.toLocaleDateString("de-DE")}</span>`;
              }
              return `<label class="check ${S.checks[i.id] ? "done" : ""}"><input type="checkbox" data-check="${i.id}" ${S.checks[i.id] ? "checked" : ""}>
              <div><div class="t">${esc(i.title)}${due}</div>${i.note ? `<div class="muted">${esc(i.note)}</div>` : ""}</div></label>`;
            })
            .join("")}
          ${S.custom
            .filter((c) => c.group === g.id)
            .map((c) => `<label class="check ${S.checks[c.id] ? "done" : ""}"><input type="checkbox" data-check="${c.id}" ${S.checks[c.id] ? "checked" : ""}><div class="t">${esc(c.title)}</div><button class="btn small danger" data-delcustom="${c.id}" style="margin-left:auto" aria-label="Punkt löschen">✕</button></label>`)
            .join("")}
          <div class="row" style="margin-top:6px"><input placeholder="Eigener Punkt" data-newin="${g.id}" style="flex:1"><button class="btn small secondary" data-add="${g.id}" aria-label="Punkt hinzufügen">+</button></div>
        </div>`;
          },
        )
        .join("")}`;
  };
  return groups("Vor der Tour", VOR_DER_TOUR, true) + groups("Packliste", PACKLISTE, false) +
    `<div class="row"><button class="btn danger" id="resetChecks">Packliste zurücksetzen</button></div>`;
}

function bindListen() {
  panel().querySelectorAll<HTMLInputElement>("[data-check]").forEach((cb) =>
    cb.addEventListener("change", async () => {
      S.checks[cb.dataset.check!] = cb.checked;
      await saveChecks(S.checks);
      render(); // Zähler und Fortschritt aktualisieren
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-add]").forEach((b) =>
    b.addEventListener("click", async () => {
      const g = b.dataset.add!;
      const inp = panel().querySelector<HTMLInputElement>(`[data-newin="${g}"]`)!;
      if (!inp.value.trim()) return;
      S.custom.push({ id: `custom-${Date.now()}`, group: g, title: inp.value.trim() });
      await saveCustomItems(S.custom);
      render();
    }),
  );
  panel().querySelectorAll<HTMLInputElement>("[data-newin]").forEach((inp) =>
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") panel().querySelector<HTMLElement>(`[data-add="${inp.dataset.newin}"]`)?.click();
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-delcustom]").forEach((b) =>
    b.addEventListener("click", async (e) => {
      e.preventDefault();
      const before = S.custom;
      S.custom = S.custom.filter((c) => c.id !== b.dataset.delcustom);
      await saveCustomItems(S.custom);
      render();
      toast("Punkt gelöscht", 8000, { label: "Rückgängig", run: async () => { S.custom = before; await saveCustomItems(S.custom); render(); } });
    }),
  );
  $("#resetChecks")?.addEventListener("click", async () => {
    const before = { ...S.checks };
    for (const g of PACKLISTE) for (const i of g.items) delete S.checks[i.id];
    await saveChecks(S.checks);
    render();
    toast("Packliste zurückgesetzt", 8000, { label: "Rückgängig", run: async () => { S.checks = before; await saveChecks(S.checks); render(); } });
  });
}

// ---------- Notfall ----------
function renderNotfall(): string {
  // Ohne GPS: ab Start der aktuellen Etappe bzw. der Route, damit die Seite nie leer bleibt
  const st = S.stages.find((x) => !S.plan.done.includes(x.day)) ?? S.stages[0];
  const fallback: LonLat | null = S.plan.line.length > 1 ? S.plan.line[st ? indexAtKm(S.cum, st.fromKm) : 0] : null;
  const ref = S.pos ?? fallback;
  const gpsNote = S.pos ? "" : `<div class="card warnbox"><b>📡 ${S.gps === "verweigert" ? "Standort nicht erlaubt" : S.gps === "fehler" ? "Kein GPS-Empfang" : "Warte auf GPS …"}</b>
    <div class="muted">${fallback ? `Entfernungen gelten ab ${st ? `Start von Tag ${st.day}` : "Routenstart"}, nicht ab eurem Standort.` : "Ohne Standort und ohne Route kann ich keine Orte in der Nähe zeigen."}
    ${S.gps === "verweigert" ? " Standort in den App- bzw. Browser-Einstellungen erlauben." : ""}</div>
    <div class="row" style="margin-top:6px"><button class="btn small secondary" id="gpsRetry">Standort erneut abfragen</button></div></div>`;
  const near = (cats: Cat[]) =>
    ref && S.index
      ? S.index.nearest(ref, new Set(cats), 80, 3)
          .map((r) => `<div class="list-item click" data-poi="${r.poi.id}"><span class="ico">${CAT_INFO[r.poi.cat].icon}</span><div class="main"><b>${esc(poiName(r.poi))}</b>
            <div class="muted">${r.poi.x.oh ? esc(r.poi.x.oh) : ""}</div>${r.poi.x.tel ? `<a href="tel:${esc(r.poi.x.tel.replace(/\s/g, ""))}">${esc(r.poi.x.tel)}</a>` : ""}</div><span class="dist">${km(r.km, 1)}</span></div>`)
          .join("") || `<p class="muted">Nichts im Umkreis von 80 km.</p>`
      : `<p class="muted">${S.index ? "Kein Standort bekannt." : "Ortsdaten werden geladen …"}</p>`;
  return `<div class="card row"><a class="btn danger" href="tel:112" style="font-size:18px">📞 112 Notruf</a><a class="btn secondary" href="tel:1177">1177 Vårdguiden</a>
    <button class="btn secondary" id="smsPos">📍 Standort per SMS</button></div>
    ${gpsNote}
    <h2>Nächste Apotheke</h2><div class="card">${near(["apotek"])}</div>
    <h2>Nächste Vårdcentral / Klinik</h2><div class="card">${near(["vard"])}</div>
    <h2>Notfallkarten</h2>
    ${S.people.map((p, i) => `<div class="card"><div class="row between"><b>${esc(p.name)}</b><button class="btn small secondary" data-editp="${i}">Bearbeiten</button></div>
      ${p.birth ? `<div>Geb.: ${esc(p.birth)}</div>` : ""}${p.blood ? `<div>Blutgruppe: ${esc(p.blood)}</div>` : ""}
      ${p.allergies ? `<div class="warn">Allergien: ${esc(p.allergies)}</div>` : ""}${p.meds ? `<div>Medikamente: ${esc(p.meds)}</div>` : ""}${p.notes ? `<div class="muted">${esc(p.notes)}</div>` : ""}</div>`).join("")}
    <div class="card content">${NOTFALL_INFO}</div>
    <h2>Schwedisch für den Notfall</h2><div class="card"><table>${SCHWEDISCH_SAETZE.map((s) => `<tr><td>${esc(s.de)}</td><td><b>${esc(s.sv)}</b></td></tr>`).join("")}</table></div>`;
}

function bindNotfall() {
  bindPoiClicks();
  $("#gpsRetry")?.addEventListener("click", () => { S.gps = "wartet"; render(); startGps(); });
  $("#smsPos")?.addEventListener("click", () => {
    if (!S.pos) return toast("Position noch unbekannt – GPS einschalten und kurz warten", 4000);
    const [lon, lat] = S.pos;
    const body = `Unser Standort: ${lat.toFixed(5)}, ${lon.toFixed(5)} https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=16/${lat.toFixed(5)}/${lon.toFixed(5)}`;
    location.href = `sms:?body=${encodeURIComponent(body)}`;
  });
  panel().querySelectorAll<HTMLElement>("[data-editp]").forEach((b) =>
    b.addEventListener("click", () => {
      const i = Number(b.dataset.editp);
      const p = S.people[i];
      const f = (k: keyof Person, label: string) => `<label style="display:block;margin:6px 0">${label}<br><input data-f="${k}" value="${esc(p[k] ?? "")}" style="width:100%"></label>`;
      openSheet(
        `<h3>Notfallkarte</h3>${f("name", "Name")}${f("birth", "Geburtsdatum")}${f("blood", "Blutgruppe")}${f("allergies", "Allergien")}${f("meds", "Medikamente")}${f("notes", "Sonstiges (z.B. Versicherungsnr.)")}
        <button class="btn" id="saveP">Speichern</button>`,
        (el) => el.querySelector("#saveP")!.addEventListener("click", async () => {
          el.querySelectorAll<HTMLInputElement>("[data-f]").forEach((inp) => ((p as any)[inp.dataset.f!] = inp.value.trim()));
          await savePeople(S.people);
          closeSheet();
          render();
        }),
      );
    }),
  );
}

// ---------- Mehr ----------
function renderMehr(): string {
  const packFor = (r: Region) => S.packs.find((p) => p.region === r.id);
  const native = Capacitor.isNativePlatform();
  const nurApp = `<div class="card muted">Gibt es nur in der Android-App. Im Browser wird immer die Online-Karte genutzt.</div>`;
  return `${renderSync()}<h2>Offline-Karten</h2>${native ? `
    <p class="muted">Vor der Abfahrt im WLAN laden. Ein Paket pro Region, je etwa 30–150 MB. Orte, Etappen und Listen funktionieren auch ohne Kartenpaket offline.</p>
    <div class="card">${REGIONS.map((r) => {
      const p = packFor(r);
      return `<div class="list-item"><div class="main"><b>${esc(r.name)}</b><div class="muted">${p ? `geladen ${esc(p.date)} · ${(p.bytes / 1e6).toFixed(0)} MB` : "nicht geladen"}</div><div class="progress" id="prog-${r.id}"></div></div>
        ${p ? `<button class="btn small danger" data-delpack="${r.id}">Löschen</button>` : `<button class="btn small" data-getpack="${r.id}">Laden</button>`}</div>`;
    }).join("")}</div>
    <div class="card"><label>Kartenquelle <select id="mapSource"><option value="auto">Automatisch (online, sonst Paket)</option>
      ${S.packs.map((p) => `<option value="${p.region}" ${S.mapSource === p.region ? "selected" : ""}>Offline: ${esc(REGIONS.find((r) => r.id === p.region)?.name ?? p.region)}</option>`).join("")}</select></label></div>` : nurApp}
    <h2>Luftbild (Esri)</h2><div class="card"><p class="muted">Kostenloses Konto auf location.arcgis.com anlegen, unter Developer credentials einen API-Schlüssel mit dem Recht 'Basemaps' erstellen und hier einfügen. Der Schlüssel bleibt nur auf diesem Gerät.</p>
      <input type="password" id="esriKey" placeholder="API-Schlüssel" value="${esc(S.esriKey)}" autocomplete="off" style="width:100%">
      <div class="row" style="margin-top:8px"><button class="btn small" id="esriSave">Speichern</button><button class="btn small danger" id="esriDel">Löschen</button></div></div>
    <h2>Erinnerungen</h2><div class="card"><p>Während der Tour täglich um 8:30 „Wind und Etappe checken“ und um 15:30 „Camp aufbauen, Wasser auffüllen, Zeckencheck“.</p>
      ${native ? `<button class="btn" id="notify">Erinnerungen einplanen</button>` : `<p class="muted">Erinnerungen kann nur die Android-App einplanen.</p>`}</div>
    <h2>Xiaomi-Handys einrichten</h2><div class="card content">${XIAOMI_HILFE}</div>
    <h2>Allemansrätten</h2><div class="card content">${ALLEMANSRAETT}</div>
    <h2>Fähren nach Schweden</h2><div class="card">${(transportRules as Rule[]).filter((r) => r.type === "ferry").map((r) => `<details><summary><b>${esc(r.name)}</b></summary><p>🚲 ${esc(r.bikesNote)}</p><p>🛺 ${esc(r.trailerNote)}</p>${r.cost ? `<p>💶 ${esc(r.cost)}</p>` : ""}<p class="muted"><a href="${esc(r.sourceUrl)}" target="_blank">Quelle</a>, Stand ${esc(r.checkedDate)}</p></details>`).join("")}</div>
    <h2>Über die App</h2><div class="card muted">Ortsdaten: © OpenStreetMap-Mitwirkende (ODbL), Stand ${esc(S.index?.generated ?? "?")}. Karten: OpenFreeMap / Protomaps. Routing: BRouter. Wetter und Brandrisiko: SMHI (CC BY 4.0). Zugregeln: eigene Recherche, vor der Reise prüfen.</div>`;
}

function bindMehr() {
  bindSync();
  panel().querySelectorAll<HTMLElement>("[data-getpack]").forEach((b) =>
    b.addEventListener("click", async () => {
      const id = b.dataset.getpack!;
      const prog = $(`#prog-${id}`);
      (b as HTMLButtonElement).disabled = true;
      try {
        await downloadPack(id, (pct, mb) => (prog.textContent = pct >= 0 ? `${pct} % (${mb.toFixed(0)} MB)` : `${mb.toFixed(0)} MB …`));
        S.packs = await listPacks();
        toast("Kartenpaket geladen");
      } catch (e) {
        toast(`Download fehlgeschlagen: ${(e as Error).message}`, 4000);
      }
      render();
    }),
  );
  panel().querySelectorAll<HTMLElement>("[data-delpack]").forEach((b) =>
    b.addEventListener("click", async () => {
      await deletePack(b.dataset.delpack!);
      S.packs = await listPacks();
      if (S.mapSource === b.dataset.delpack) S.mapSource = "auto";
      render();
    }),
  );
  $("#mapSource")?.addEventListener("change", async (e) => {
    S.mapSource = (e.target as HTMLSelectElement).value;
    await save("mapSource", S.mapSource);
    await chooseMapStyle();
  });
  $("#notify")?.addEventListener("click", scheduleReminders);
  const setKey = async (k: string) => {
    S.esriKey = k;
    await save("esriKey", k);
    if (S.sat) applySat();
    toast(k ? "Schlüssel gespeichert" : "Schlüssel gelöscht");
    render();
  };
  $("#esriSave")?.addEventListener("click", () => setKey($<HTMLInputElement>("#esriKey").value.trim()));
  $("#esriDel")?.addEventListener("click", () => setKey(""));
}

async function scheduleReminders() {
  if (!S.plan.startDate) return toast("Bitte zuerst ein Startdatum setzen");
  try {
    const perm = await LocalNotifications.requestPermissions();
    if (perm.display !== "granted") return toast("Benachrichtigungen nicht erlaubt");
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
    const n: any[] = [];
    const days = Math.max(tripDays(S.plan), S.days.length);
    for (let d = 1; d <= days; d++) {
      const date = dateOfDay(d)!;
      const morning = new Date(date); morning.setHours(8, 30, 0, 0);
      const camp = new Date(date); camp.setHours(15, 30, 0, 0);
      if (morning > new Date()) n.push({ id: 1000 + d, title: `Tag ${d}: guten Morgen!`, body: "Wind und Etappe in der App checken.", schedule: { at: morning, allowWhileIdle: true } });
      if (camp > new Date()) n.push({ id: 2000 + d, title: "15:30 – Camp-Zeit", body: "Camp aufbauen, Wasser auffüllen, Zeckencheck.", schedule: { at: camp, allowWhileIdle: true } });
    }
    await LocalNotifications.schedule({ notifications: n });
    toast(`${n.length} Erinnerungen eingeplant`);
  } catch (e) {
    toast(`Erinnerungen gehen nur in der Android-App (${(e as Error).message})`, 4000);
  }
}

// ---------- GPS ----------
let gpsWatch: string | null = null;
async function startGps() {
  const setGps = (g: typeof S.gps) => {
    if (S.gps === g) return;
    S.gps = g;
    if (S.tab === "notfall") render();
  };
  try {
    if (gpsWatch) { await Geolocation.clearWatch({ id: gpsWatch }); gpsWatch = null; }
    if (Capacitor.isNativePlatform()) {
      const perm = await Geolocation.requestPermissions();
      if (perm.location === "denied") return setGps("verweigert");
    }
    gpsWatch = await Geolocation.watchPosition({ enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 }, (pos, err) => {
      if (err && !pos) {
        // code 1 = PERMISSION_DENIED (Browser); sonst kein Empfang/Zeitüberschreitung
        if (!S.pos) setGps((err as { code?: number }).code === 1 || /denied|permission/i.test(String(err.message)) ? "verweigert" : "fehler");
        return;
      }
      if (!pos || S.fake.on) return;
      const prev = S.pos;
      S.pos = [pos.coords.longitude, pos.coords.latitude];
      S.posAccuracy = pos.coords.accuracy;
      S.gps = "ok";
      mv?.setPosition(S.pos);
      // Panel nur bei spürbarer Bewegung neu zeichnen (Akku)
      if (!prev || haversineKm(prev, S.pos) > 0.2) {
        if (S.tab === "unterwegs" || S.tab === "notfall") render();
      }
    });
  } catch {
    setGps("fehler");
  }
}

// ---------- Sync Laptop <-> Handy ----------
async function refreshSyncStatus() {
  S.sync.cfg = await loadConfig();
  const st = await getState();
  S.sync.last = st.lastSync ?? "";
  S.sync.error = st.lastError ?? "";
  S.sync.dirty = st.dirty;
  if (S.tab === "mehr") render();
  else renderHeader();
}

async function applySynced() {
  S.plan = await loadPlan();
  S.checks = await loadChecks();
  S.custom = await loadCustomItems();
  S.people = await loadPeople();
  recompute();
  if (S.plan.line.length > 1) mv.fit(bboxOf(S.plan.line));
  render();
  toast("Neuer Stand vom anderen Gerät übernommen");
}

function resolveConflict(c: Conflict): Promise<boolean> {
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "?");
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; closeSheet(); resolve(v); } };
    openSheet(
      `<h2>Zwei verschiedene Stände</h2>
      <p>Der Plan wurde auf diesem Gerät <b>und</b> auf einem anderen Gerät geändert. Welcher Stand soll gelten?</p>
      <div class="card"><b>Anderes Gerät</b> (${esc(c.remote.device)}): gespeichert ${esc(when(c.remote.updated))}</div>
      <div class="card"><b>Dieses Gerät</b>: zuletzt geändert ${esc(when(c.localUpdated))}</div>
      <div class="row"><button class="btn" id="takeRemote">Anderes Gerät übernehmen</button><button class="btn secondary" id="keepLocal">Diesen Stand behalten</button></div>
      <p class="muted">Der andere Stand bleibt in der Versionsgeschichte des GitHub-Repos erhalten.</p>`,
      (el) => {
        el.querySelector("#takeRemote")!.addEventListener("click", () => finish(true));
        el.querySelector("#keepLocal")!.addEventListener("click", () => finish(false));
        // Schließen ohne Wahl: eigenen Stand behalten
        el.querySelector(".close")!.addEventListener("click", () => finish(false));
      },
    );
  });
}

function renderSync(): string {
  const y = S.sync;
  if (!y.cfg) {
    return `<h2>Sync Laptop ↔ Handy</h2><div class="card">
      <p class="muted">Plan, Packliste und Personen über ein <b>privates</b> GitHub-Repo zwischen Geräten abgleichen. <a href="https://github.com/kuchenkabel/schweden-radtour-app/blob/main/docs/SYNC.md" target="_blank">Anleitung</a></p>
      <label>Sync-Code vom anderen Gerät <input type="text" id="syncCode" placeholder="RT1-…" autocomplete="off" style="width:100%"></label>
      <div class="row" style="margin-top:6px"><button class="btn small" id="syncUseCode">Mit Sync-Code verbinden</button></div>
      <details style="margin-top:10px"><summary>Erstes Gerät: Repo und Token eingeben</summary>
        <label>Repo <input type="text" id="syncRepo" placeholder="besitzer/radtour-daten" autocomplete="off" style="width:100%"></label>
        <label>Token <input type="password" id="syncToken" placeholder="github_pat_…" autocomplete="off" style="width:100%"></label>
        <div class="row" style="margin-top:6px"><button class="btn small" id="syncConnect">Verbinden</button></div>
      </details></div>`;
  }
  const last = y.last ? new Date(y.last).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "noch nie";
  const status = y.busy ? "Gleiche ab …" : y.error ? `⚠️ ${esc(y.error)}` : y.dirty ? "Änderungen warten auf Upload" : "✓ Aktuell";
  return `<h2>Sync Laptop ↔ Handy</h2><div class="card">
    <div>Verbunden mit <b>${esc(y.cfg.repo)}</b></div>
    <div class="muted">${status} · zuletzt abgeglichen ${esc(last)}</div>
    <div class="row" style="margin-top:8px"><button class="btn small" id="syncNow">Jetzt abgleichen</button><button class="btn small secondary" id="syncCopy">Sync-Code fürs andere Gerät</button><button class="btn small danger" id="syncOff">Trennen</button></div>
    <p class="muted">Der Sync-Code enthält den Zugangsschlüssel. Nur an eigene Geräte schicken.</p></div>`;
}

async function doConnect(cfg: SyncConfig) {
  S.sync.busy = true;
  render();
  try {
    const { warning } = await connect(cfg);
    toast(warning ?? "Sync verbunden", warning ? 6000 : 2600);
  } catch (e) {
    toast(`Verbinden fehlgeschlagen: ${(e as Error).message}`, 5000);
  }
  S.sync.busy = false;
  await refreshSyncStatus();
  render();
}

function bindSync() {
  $("#syncUseCode")?.addEventListener("click", () => {
    try { doConnect(parseSyncCode($<HTMLInputElement>("#syncCode").value)); } catch (e) { toast((e as Error).message, 4000); }
  });
  $("#syncConnect")?.addEventListener("click", () => {
    try {
      const token = $<HTMLInputElement>("#syncToken").value.trim();
      if (!token) return toast("Bitte Token eingeben");
      doConnect({ repo: normalizeRepo($<HTMLInputElement>("#syncRepo").value), token, path: "radtour-sync.json" });
    } catch (e) { toast((e as Error).message, 4000); }
  });
  $("#syncNow")?.addEventListener("click", async () => {
    S.sync.busy = true; render();
    await syncNow();
    S.sync.busy = false;
    await refreshSyncStatus();
    toast(S.sync.error ? `Sync: ${S.sync.error}` : "Abgeglichen");
  });
  $("#syncCopy")?.addEventListener("click", async () => {
    const code = makeSyncCode(S.sync.cfg!);
    try {
      await navigator.clipboard.writeText(code);
      toast("Sync-Code kopiert – z. B. per Messenger an dich selbst schicken");
    } catch {
      openSheet(`<h2>Sync-Code</h2><p>Diesen Code im anderen Gerät unter Mehr → Sync einfügen:</p><textarea readonly style="width:100%;height:120px">${esc(code)}</textarea>`);
    }
  });
  $("#syncOff")?.addEventListener("click", async () => {
    const cfg = S.sync.cfg;
    await disconnect();
    await refreshSyncStatus();
    toast("Sync getrennt (Daten auf diesem Gerät bleiben)", 8000, cfg ? { label: "Rückgängig", run: () => doConnect(cfg) } : undefined);
  });
}

// ---------- Start ----------
/** Unerwartete Fehler nicht still verschlucken, aber auch nicht mit Meldungen fluten. */
let lastErrToast = 0;
function reportError(msg: string) {
  console.log(`[fehler] ${msg}`);
  if (Date.now() - lastErrToast < 10000) return;
  lastErrToast = Date.now();
  toast(`Da ist etwas schiefgegangen: ${msg.slice(0, 120)}`, 5000);
}
window.addEventListener("error", (e) => { if (e.message) reportError(e.message); });
window.addEventListener("unhandledrejection", (e) => reportError(String((e.reason as Error)?.message ?? e.reason)));

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!$("#sheet").hidden) closeSheet();
  else if (S.pickMode) setPickMode(false);
  else if (S.addMode) { S.addMode = false; render(); }
});

// Im Browser warnen, wenn beim Schließen noch Änderungen nicht hochgeladen sind
window.addEventListener("beforeunload", (e) => {
  if (!Capacitor.isNativePlatform() && S.sync.cfg && S.sync.dirty) { e.preventDefault(); e.returnValue = ""; }
});

async function init() {
  S.plan = await loadPlan();
  S.checks = await loadChecks();
  S.custom = await loadCustomItems();
  S.people = await loadPeople();
  S.mapSource = await load("mapSource", "auto");
  S.access = (await load<Record<string, Access> | null>("access", null)) ?? {};
  S.esriKey = await load("esriKey", "");
  S.eigRadius = await load("eignungRadius", 500);
  S.altRadius = await load("altRadius", 5);
  const wantSat = await load("sat", false);
  S.cycle = await load("cycleLayer", false);
  const vis = await load<Cat[] | null>("visibleCats", null);
  if (vis) S.visible = new Set(vis.includes("camping") && !vis.includes("lager") ? [...vis, "lager"] : vis);
  const nc = await load<Cat[] | null>("nextCats", null);
  if (nc) S.nextCats = new Set(nc);
  const w = await load<any>("weather", null);
  if (w) S.weather = { ...w, hours: w.hours.map((h: any) => ({ ...h, time: new Date(h.time) })) };

  mv = createMap($("#map"), BLANK_STYLE);
  mv.onPoiClick(showPoi);
  mv.map.on("click", (e) => {
    if (!S.addMode || S.tab !== "planen") return;
    applyEdit(appendPoint(currentEdit(), [e.lngLat.lng, e.lngLat.lat]));
  });
  mv.onWaypointDrag((i, p) => applyEdit(movePoint(currentEdit(), i, p)));
  mv.onWaypointClick((i) => waypointMenu(i));
  mv.onRouteDrag((at, to) => applyEdit(insertPoint(currentEdit(), at, to)));
  mv.map.on("style.load", updateMap);
  mv.onPick((p) => {
    if (S.fake.picking) {
      S.fake.picking = false;
      mv.setPickMode(false);
      S.pos = p;
      mv.setPosition(p);
      render();
      return;
    }
    checkPoint(p);
  });
  $("#btnPick").addEventListener("click", () => setPickMode(!S.pickMode));
  $("#btnSat").addEventListener("click", () => setSat(!S.sat));
  await initSplitter();

  document.querySelectorAll<HTMLElement>("nav#tabs button").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab as Tab)));
  setTab(S.plan.line.length > 1 ? "unterwegs" : "planen");

  S.online = await isOnline();
  loadTestRegions();
  await chooseMapStyle();
  if (wantSat) await setSat(true);
  if (S.cycle) mv.setCycleRoutes(true);
  window.addEventListener("online", async () => { S.online = await isOnline(); accessRetries = 0; scheduleAccess(); chooseMapStyle(); refreshWeather(); render(); });
  window.addEventListener("offline", () => { S.online = false; chooseMapStyle(); render(); });

  try {
    S.busy = "Lade Ortsdaten …";
    S.index = await loadPois();
    try { await loadCamp(S.index); } catch (e) { console.log(`[pois] Zeltplatz-Fehler: ${(e as Error).message}`); }
    applyLagerplaetze(S.index);
    applyPruefung(S.index);
    S.busy = "";
  } catch (e) {
    S.busy = `Ortsdaten fehlen: ${(e as Error).message}`;
    console.log(`[pois] Fehler: ${(e as Error).message}`);
  }
  recompute();
  console.log(`[app] ${S.index?.all.length ?? 0} Orte, ${S.stages.length} Etappen`);
  if (S.plan.line.length > 1) mv.fit(bboxOf(S.plan.line));
  render();
  startGps();
  refreshWeather();
  setInterval(refreshWeather, 30 * 60 * 1000);
  initIncoming();
  initSync({
    apply: applySynced,
    resolve: resolveConflict,
    status: refreshSyncStatus,
    // Kurzfassung für die Übersichtsseite auf dem Homeserver (Etappen, Schlafplätze, Listen)
    summary: () => (S.plan && S.index ? buildSummary({ plan: S.plan, days: S.days, routePois: S.routePois, checks: S.checks, custom: S.custom }) : null),
    summaryOutdated,
  });
  refreshSyncStatus();
  selftest();
}

/** Nur für den Emulator-Test: lädt ein Kartenpaket wirklich herunter und meldet das Ergebnis im Log. */
async function selftest() {
  const region = await load<string>("selftestDownload", "");
  if (!region) return;
  await save("selftestDownload", "");
  try {
    const pack = await downloadPack(region, () => {});
    // Datei muss lokal liegen (loadGrid würde sonst still nachladen)
    const st = await Filesystem.stat({ path: `eignung/${region}.bin`, directory: Directory.Data });
    const g = await loadGrid(region);
    const eig = `${st.size} Bytes, ${g.header.nx}x${g.header.ny}`;
    console.log(`[selftest] OK ${region} ${pack.bytes} Bytes, Eignung ${eig}`);
  } catch (e) {
    console.log(`[selftest] FEHLER ${region}: ${(e as Error).message}`);
  }
}

init();
