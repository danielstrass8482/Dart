/**
 * camera.js — tablet side of camera autoscoring (X01 incl. Co-op/tournament).
 *
 * The phone (camera.html, js/cameraRemote.js) detects each dart and sends a
 * suggestion; here it appears as a marker on the board + label in the next
 * throw slot + a large OK button. OK enters it through processX01Hit (so
 * bust/checkout/callouts are unchanged); tapping the board instead enters the
 * tapped value as always. Every dart becomes a training sample:
 *   dart_users/<uid>/camera_samples/<id>  (metadata, outcome accepted |
 *     corrected | manual | dismissed)
 *   Storage dart_camera_samples/<uid>/<sessionId>/<imgId>.jpg (after-image;
 *     before-image = previous dart's image or the empty-board reference)
 * The camera is off by default in every game ("Kamera" button on the board).
 * Manual input never depends on it: with the camera off, disconnected or
 * paused the game behaves exactly as before.
 */
import { state } from "./state.js";
import { t } from "./i18n.js?v=3";
import { hitFromXY } from "./board.js?v=2";
import { processX01Hit, renderX01, x01Hooks } from "./x01.js?v=2";
import { cameraURL, newCode, tempImageDocId, sampleImagePath, appVersion } from "./camSession.js";
import { compareLabels } from "./camVision.js";

const LATE_MS = 2500;  // a suggestion arriving this long after a manual tap still belongs to that dart
const T = (k, vars = {}) => Object.entries(vars).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), t(k));
const $ = (id) => document.getElementById(id);

const C = {
  code: null, sessionId: null, unsub: null, data: null, on: false, cfgRef: null,
  seen: 0, fifo: [], accepting: null, late: null, frameSeq: 0, waitFrame: new Map(),
  images: new Map(), tempIds: new Set(), lastRef: null, session: { n: 0, exact: 0 }, writes: Promise.resolve(),
};
window.__camTablet = C; // tests

// ── Helpers ───────────────────────────────────────────────────────────────────
const camState = () => C.data?.cam?.state || null;
const paused = () => (C.data?.cam?.reason && camState() === "play" ? C.data.cam.reason : null);
const ready = () => camState() === "play" && !paused();
const inX01 = () => $("x01")?.classList.contains("active") && !!state.x01?.scores;
function usable() {
  return C.on && C.code && ready() && inX01() && !state.cfg.online && !state.cfg.isBot?.[state.x01.current];
}
const inputOpen = () => !state.x01.winner && !state.x01.bust && state.x01.throws.length < 3;
const hitOf = (ev) => hitFromXY(ev.svgX, ev.svgY) || { score: 0, label: "Miss", miss: true };
const slim = (ev) => ev && { svgX: ev.svgX, svgY: ev.svgY, label: ev.label, score: ev.score, conf: ev.conf, area: ev.area ?? null, elong: ev.elong ?? null, axis: ev.axis ?? null, borderMm: ev.borderMm ?? null, tipImg: ev.tipImg ?? null };
const sampleId = () => `${C.sessionId}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

// ── Session ───────────────────────────────────────────────────────────────────
async function openDialog() {
  $("cam-backdrop").classList.add("visible");
  if (!C.code) await startSession();
  renderDialog();
}
function closeDialog() { $("cam-backdrop").classList.remove("visible"); }

async function startSession() {
  if (!window.dartDB) { $("cam-status").textContent = t("db_nicht_bereit"); return; }
  const code = newCode(), d = new Date();
  const sessionId = `cam-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}-${code}`;
  try { await window.dartDB.createCameraSession(code, { sessionId, tablet: { on: C.on } }); }
  catch (e) { $("cam-status").textContent = t("fehler_prefix") + e.message; return; }
  Object.assign(C, { code, sessionId, seen: 0, fifo: [], data: null, session: { n: 0, exact: 0 } });
  C.unsub = window.dartDB.watchVideoSession(code, onSession);
}
async function stopSession() {
  if (!C.code) return;
  C.unsub?.(); C.unsub = null;
  const code = C.code, temps = [...C.tempIds].map((id) => tempImageDocId(code, id));
  C.code = null; C.data = null; C.fifo = []; C.on = false; C.tempIds.clear();
  setPending(null);
  renderDialog(); renderToggle(); // at once: the writes below may wait for the network
  await C.writes.catch(() => {});
  window.dartDB?.deleteCameraSession(code, temps).catch(() => {});
}
function setOn(on) {
  C.on = on;
  if (!on) { dropFifo(); }
  if (C.code) window.dartDB?.updateVideoSession(C.code, { tablet: { on, inGame: inX01() } }).catch(() => {});
  renderToggle(); renderDialog(); showPending();
}

function onSession(data) {
  if (!C.code) return;
  C.data = data;
  const events = (data.events || []).filter((e) => e.seq > C.seen).sort((a, b) => a.seq - b.seq);
  for (const ev of events) { C.seen = Math.max(C.seen, ev.seq); handleEvent(ev); }
  if (!ready()) dropFifo();
  renderDialog(); renderToggle(); showPending();
}

function handleEvent(ev) {
  if (ev.imgId) C.tempIds.add(ev.imgId);
  if (ev.type === "dart") {
    if (!usable() || !Number.isFinite(ev.svgX) || !Number.isFinite(ev.svgY) || !ev.label) { discardImage(ev.imgId); return; }
    if (C.late && Date.now() < C.late.until) { // entered by hand a moment before the suggestion came
      const s = C.late; C.late = null; clearTimeout(s.timer);
      finishSample({ ...s, ev, imgId: ev.imgId, beforeId: ev.beforeId });
      return;
    }
    C.fifo.push(ev);
  } else if (ev.type === "frame") {
    const s = C.waitFrame.get(ev.reqId);
    if (s) { C.waitFrame.delete(ev.reqId); finishSample({ ...s, imgId: ev.imgId, beforeId: ev.beforeId }); }
    else discardImage(ev.imgId);
  } else if (ev.type === "takeout" || ev.type === "resumed" || ev.type === "paused") {
    dropFifo();
    C.lastRef = ev.imgId || null;
  }
}

/** Suggestions nobody confirmed (turn over, darts pulled, camera off): forget them and their images. */
function dropFifo() {
  for (const ev of C.fifo) discardImage(ev.imgId);
  C.fifo = [];
  setPending(null);
}
function discardImage(imgId) {
  if (!imgId || !C.code || C.images.has(imgId)) return;
  C.tempIds.delete(imgId);
  window.dartDB?.deleteCameraTempImage(tempImageDocId(C.code, imgId));
}

// ── Suggestion UI ─────────────────────────────────────────────────────────────
function setPending(ev) {
  const changed = (state.camPending || null) !== (ev || null);
  state.camPending = ev || null;
  drawMarker(ev);
  const box = $("cam-suggest");
  if (box) {
    if (ev) {
      box.hidden = false; box.classList.remove("paused");
      $("cam-suggest-label").textContent = `📷 ${ev.label}`;
      $("cam-suggest-conf").textContent = `${Math.round((ev.conf ?? 0) * 100)} %`;
      $("cam-ok").hidden = false; $("cam-x").hidden = false;
    } else if (C.on && C.code && paused() && inX01()) {
      box.hidden = false; box.classList.add("paused");
      $("cam-suggest-label").textContent = t("cam_pause_" + paused());
      $("cam-suggest-conf").textContent = "";
      $("cam-ok").hidden = true; $("cam-x").hidden = true;
    } else { box.hidden = true; box.classList.remove("paused"); }
  }
  if (changed && inX01()) renderX01();
}
function showPending() {
  if (!inX01()) { setPending(null); return; }
  setPending(usable() && inputOpen() && C.fifo.length ? C.fifo[0] : null);
}
function drawMarker(ev) {
  const svg = state.boardSVG;
  if (!svg) return;
  let g = svg.querySelector("#board-svg-cam");
  if (!g) { g = document.createElementNS("http://www.w3.org/2000/svg", "g"); g.id = "board-svg-cam"; g.setAttribute("pointer-events", "none"); svg.insertBefore(g, svg.querySelector("#board-svg-overlay")); }
  g.innerHTML = ev ? `<circle cx="${ev.svgX}" cy="${ev.svgY}" r="10" fill="rgba(79,209,197,.25)" stroke="#4fd1c5" stroke-width="2.5" stroke-dasharray="4 3"/><circle cx="${ev.svgX}" cy="${ev.svgY}" r="2.5" fill="#4fd1c5"/>` : "";
}

/** OK button: enter the suggestion exactly like a board tap at its position. */
function accept() {
  if (!usable() || !inputOpen() || !C.fifo.length) return;
  const ev = C.fifo.shift();
  C.accepting = ev;
  try { processX01Hit(hitOf(ev), ev.svgX, ev.svgY); }
  finally { C.accepting = null; }
  showPending();
}
function dismiss() {
  if (!C.fifo.length) return;
  const ev = C.fifo.shift();
  finishSample({ id: sampleId(), ev, final: null, outcome: "dismissed", imgId: ev.imgId, beforeId: ev.beforeId, ctx: context(null) });
  showPending();
}

// ── X01 hooks ─────────────────────────────────────────────────────────────────
function onThrow(throwObj) {
  if (!C.code || !C.on || !ready() || state.cfg.online || state.cfg.isBot?.[state.x01.current]) return;
  if (throwObj.bouncer) return;
  const final = { svgX: throwObj.svgX, svgY: throwObj.svgY, label: throwObj.label, score: throwObj.score };
  const id = sampleId(), ctx = context(throwObj);
  throwObj.camSampleId = id;
  if (C.accepting) {
    const ev = C.accepting;
    throwObj.camEv = ev;
    finishSample({ id, ev, final, outcome: "accepted", imgId: ev.imgId, beforeId: ev.beforeId, ctx });
  } else if (C.fifo.length) {
    const ev = C.fifo.shift();
    throwObj.camEv = ev;
    finishSample({ id, ev, final, outcome: "corrected", imgId: ev.imgId, beforeId: ev.beforeId, ctx });
  } else {
    // No suggestion (yet): wait briefly for a late one, else ask the phone for the current frame.
    const s = { id, ev: null, final, outcome: "manual", ctx };
    s.until = Date.now() + LATE_MS;
    if (C.late) requestFrame(C.late);
    s.timer = setTimeout(() => { if (C.late === s) { C.late = null; requestFrame(s); } }, LATE_MS);
    C.late = s;
  }
  setTimeout(showPending, 0);
}
function requestFrame(s) {
  clearTimeout(s.timer);
  if (!C.code) { finishSample(s); return; }
  const seq = ++C.frameSeq;
  C.waitFrame.set(s.id, s);
  window.dartDB?.updateVideoSession(C.code, { frameReq: { seq, id: s.id, ts: Date.now() } }).catch(() => {});
  // no answer (phone gone) → keep the label without an image
  setTimeout(() => { if (C.waitFrame.get(s.id) === s) { C.waitFrame.delete(s.id); finishSample(s); } }, 8000);
}
function onTurnEnd() { if (C.late) { const s = C.late; C.late = null; requestFrame(s); } dropFifo(); }
function onStart() {
  if (state.cfg !== C.cfgRef) { C.cfgRef = state.cfg; if (C.on) setOn(false); } // off by default in every new game
  dropFifo(); renderToggle();
}
/** After X01 undo: samples of darts taken back are marked undone, their suggestion offered again. */
export function cameraAfterUndo(before) {
  const removed = before.filter((x) => !state.x01.throws.includes(x));
  for (const x of removed.reverse()) {
    if (!x.camSampleId) continue;
    window.dartDB?.updateCameraSample(x.camSampleId, { undone: true }).catch(() => {});
    if (x.camEv && C.on) C.fifo.unshift(x.camEv);
  }
  showPending();
}

function context(throwObj) {
  const x = state.x01;
  return {
    mode: state.cfg.mode || null, coop: !!state.cfg.coop,
    dartInVisit: throwObj ? x.throws.indexOf(throwObj) + 1 : x.throws.length + 1,
    playerIndex: x.current ?? null,
  };
}

// ── Samples ───────────────────────────────────────────────────────────────────
/** Copies a temporary image to Storage once (cached per image id). */
function storeImage(imgId) {
  if (!imgId || !C.code) return Promise.resolve(null);
  if (!C.images.has(imgId)) {
    const code = C.code, sessionId = C.sessionId, uid = window.dartDB.currentUid();
    C.images.set(imgId, (async () => {
      const tmp = await window.dartDB.getCameraTempImage(tempImageDocId(code, imgId));
      if (!tmp?.bytes || !uid) return null;
      const path = sampleImagePath(uid, sessionId, imgId);
      await window.dartDB.uploadCameraImage(path, tmp.bytes);
      window.dartDB.deleteCameraTempImage(tempImageDocId(code, imgId));
      C.tempIds.delete(imgId);
      return { path, bytes: tmp.bytes.length, w: tmp.w, h: tmp.h, roi: tmp.roi, scale: tmp.scale };
    })().catch((e) => { console.warn("camera image:", e); return null; }));
  }
  return C.images.get(imgId);
}
function finishSample(s) {
  if (s.ev && s.final) { C.session.n++; if (s.ev.label === s.final.label) C.session.exact++; renderDialog(); }
  const cam = C.data?.cam || {};
  const base = {
    sessionId: C.sessionId, cameraId: C.data?.cameraId || null,
    calib: cam.calib ? { id: cam.calib.id, toBoard: cam.calib.toBoard, points: cam.calib.points, elevation: cam.calib.elevation, hfov: cam.calib.hfov, bullErrMm: cam.calib.bullErrMm, roi: cam.calib.roi, frameW: cam.w, frameH: cam.h, boardPx: cam.calib.boardPx ?? null, cameraLabel: cam.lens?.label ?? null, cameraKind: cam.lens?.kind ?? null, zoom: cam.lens?.zoom ?? null } : null,
    suggestion: slim(s.ev), final: s.final, outcome: s.outcome,
    correct: compareLabels(s.ev?.label, s.final?.label),
    ...s.ctx, ts: Date.now(), phoneVersion: C.data?.appVersion || null,
  };
  C.writes = C.writes.then(async () => {
    const [img, before] = await Promise.all([storeImage(s.imgId), storeImage(s.beforeId || null)]);
    await window.dartDB.saveCameraSample(s.id, {
      ...base, appVersion: await appVersion(),
      imagePath: img?.path || null, imgBytes: img?.bytes || null, imgW: img?.w || null, imgH: img?.h || null, imgRoi: img?.roi || null, imgScale: img?.scale || null,
      beforePath: before?.path || null,
    });
  }).catch((e) => console.warn("camera sample:", e));
  return C.writes;
}

// ── Toggle + dialog ───────────────────────────────────────────────────────────
function renderToggle() {
  const b = $("cam-toggle");
  if (!b) return;
  b.hidden = !!state.cfg?.online;
  b.classList.toggle("on", C.on && !!C.code && !paused());
  b.classList.toggle("paused", C.on && !!paused());
  b.textContent = `📷 ${C.on ? t("cam_an") : t("cam_aus")}`;
}
function statusText() {
  if (!C.code) return "";
  if (!C.data || C.data.status === "waiting") return t("cam_warte_handy");
  if (paused()) return t("cam_pause_" + paused());
  return t("cam_st_" + (camState() || "connected")) || t("cam_st_connected");
}
function renderDialog() {
  if (!$("cam-backdrop")) return;
  const connected = C.data && C.data.status !== "waiting";
  $("cam-qr-wrap").hidden = !C.code || !!connected;
  if (C.code) {
    const url = cameraURL(C.code);
    $("cam-code").textContent = C.code;
    $("cam-url").textContent = url;
    const img = $("cam-qr");
    const src = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&color=000000&bgcolor=ffffff&data=${encodeURIComponent(url)}`;
    if (img.dataset.src !== src) { img.dataset.src = src; img.src = src; }
  }
  $("cam-status").textContent = statusText();
  $("cam-status").className = "cam-status" + (ready() ? " connected" : "");
  const sw = $("btn-cam-onoff");
  sw.disabled = !C.code;
  sw.textContent = C.on ? t("cam_in_spiel_aus") : t("cam_in_spiel_an");
  sw.classList.toggle("cam-btn-gold", !C.on);
  $("btn-cam-disconnect").hidden = !C.code;
  $("cam-session-acc").textContent = C.session.n ? T("cam_sitzung_quote", { ok: C.session.exact, n: C.session.n, p: Math.round(C.session.exact / C.session.n * 100) }) : "";
}

export function initCamera() {
  x01Hooks.onThrow = onThrow; x01Hooks.onTurnEnd = onTurnEnd; x01Hooks.onStart = onStart;
  $("cam-toggle")?.addEventListener("click", (e) => { e.stopPropagation(); openDialog(); });
  $("cam-ok")?.addEventListener("click", (e) => { e.stopPropagation(); accept(); });
  $("cam-x")?.addEventListener("click", (e) => { e.stopPropagation(); dismiss(); });
  // pointerup on the board must not see clicks on the overlay buttons
  for (const id of ["cam-toggle", "cam-suggest"]) $(id)?.addEventListener("pointerup", (e) => e.stopPropagation());
  $("btn-cam-onoff")?.addEventListener("click", () => { setOn(!C.on); if (C.on) closeDialog(); });
  $("btn-cam-disconnect")?.addEventListener("click", stopSession);
  $("btn-cam-close")?.addEventListener("click", closeDialog);
  $("cam-backdrop")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closeDialog(); }); // the open dialog covers the board
  renderToggle();
}
