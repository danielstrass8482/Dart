/**
 * cameraRemote.js — phone side of camera autoscoring (camera.html?camsession=<code>).
 *
 * Steps: setup hints + drawings → camera (rear, highest resolution it
 * delivers, wake lock; lens + zoom selectable, js/camLens.js) → calibration (4 taps on the outer double ring + bull as check,
 * homography, grid overlay) → setup check (traffic lights + checklist,
 * optional 3-dart test round) → play: the detector (js/camVision.js) runs
 * on every frame and sends dart / takeout events to the tablet; images of
 * every dart go to the tablet as temporary docs (js/camSession.js).
 * Detection is local and works without network; Firebase is only needed to
 * talk to the tablet.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
import { getFirestore, doc, getDoc, setDoc, updateDoc, onSnapshot, Bytes } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";
import { getAuth, signInAnonymously, setPersistence, inMemoryPersistence } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app-check.js";
import { t, applyTranslations, SUPPORTED_LANGS } from "./i18n.js?v=3";
import { CAM_CONFIG, CAL_POINTS, calibrate, setupCheck, DartDetector, gridLines, ringDiameter } from "./camVision.js";
import { backCameras, loadLens, saveLens, zoomRange, applyZoom, openCamera } from "./camLens.js";
import { setupHelpHTML } from "./camSetupHelp.js";
import { buildBoard, hitFromXY } from "./board.js?v=2";
import { CODE_RE, pushEvent, tempImageDocId, appVersion } from "./camSession.js";

const NET_TIMEOUT_MS = Number(window.__camTimeoutMs) || 60000;

if (!localStorage.getItem("dart_lang")) {
  const browser = navigator.language.split("-")[0];
  localStorage.setItem("dart_lang", SUPPORTED_LANGS.some((l) => l.code === browser) ? browser : "en");
}
document.documentElement.lang = localStorage.getItem("dart_lang");
applyTranslations();
const T = (k, vars = {}) => Object.entries(vars).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, b), t(k));

const $ = (id) => document.getElementById(id);
const video = $("cam-video"), overlay = $("cam-overlay"), stage = $("cam-stage"), loupe = $("cam-loupe"), banner = $("cam-banner");
const code = (new URLSearchParams(location.search).get("camsession") || "").toUpperCase();
const validCode = CODE_RE.test(code);
const cameraId = localStorage.getItem("dart_camera_id") || (() => { const id = "cam-" + Math.random().toString(36).slice(2, 8); localStorage.setItem("dart_camera_id", id); return id; })();

// ── State ─────────────────────────────────────────────────────────────────────
const S = {
  step: "start", stream: null, W: 0, H: 0, taps: [], drag: -1,
  calib: null, calibN: 0, detector: null, check: null, checkOk: false,
  events: [], evSeq: 0, imgCounter: 0, lastImgId: null, tabletOn: false,
  lastDart: null, handledReq: 0, paused: null, testDarts: [], sentBytes: [],
  session: null, connected: false,
  cameras: [], lens: null, zoom: null, switching: false, looping: false,
};
window.__cam = S; // tests

// ── Firebase ──────────────────────────────────────────────────────────────────
let db, auth, sessionRef, connecting = null;
const withTimeout = (p) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(t("vr_timeout"))), NET_TIMEOUT_MS);
  p.then(resolve, reject).finally(() => clearTimeout(timer));
});
function initFirebase() {
  if (db) return;
  const app = initializeApp(window.FIREBASE_CONFIG);
  if (window.FIREBASE_APP_CHECK_RECAPTCHA_KEY) {
    try { initializeAppCheck(app, { provider: new ReCaptchaV3Provider(window.FIREBASE_APP_CHECK_RECAPTCHA_KEY), isTokenAutoRefreshEnabled: true }); }
    catch (e) { console.warn("App Check:", e.message); }
  }
  db = getFirestore(app); auth = getAuth(app);
  sessionRef = doc(db, "dart_video_sessions", code);
}
function connect() {
  connecting ||= (async () => {
    initFirebase();
    await auth.authStateReady();
    if (!auth.currentUser) { await setPersistence(auth, inMemoryPersistence); await signInAnonymously(auth); }
    // Join: first update writes this device's uid as peerUid (rules: only while empty, not expired).
    try { await updateDoc(sessionRef, { peerUid: auth.currentUser.uid, status: "connected", cameraId, appVersion: await appVersion(), cam: { state: S.step } }); }
    catch (e) { throw Object.assign(new Error(t("vr_session_unbekannt")), { gone: ["permission-denied", "not-found"].includes(e.code) }); }
    if ((await getDoc(sessionRef)).data()?.kind !== "camera") throw Object.assign(new Error(t("vr_session_unbekannt")), { gone: true });
    S.connected = true;
    $("cam-info").textContent = T("cam_verbunden", { code });
    onSnapshot(sessionRef, (s) => {
      if (!s.exists()) { S.session = null; showBanner(t("cam_session_beendet")); return; }
      S.session = s.data();
      const was = S.tabletOn;
      S.tabletOn = !!S.session.tablet?.on;
      // camera switched on at the tablet: the current board is the before-image of the next dart
      if (!was && S.tabletOn && S.step === "play" && S.detector) S.lastImgId = sendImage("ref");
      renderPlay();
      const req = S.session.frameReq;
      if (req && req.seq > S.handledReq) { S.handledReq = req.seq; handleFrameRequest(req); }
    }, () => { S.session = null; showBanner(t("cam_session_beendet")); }); // rules: a deleted session = permission-denied
  })().catch((e) => { connecting = null; throw e; });
  return withTimeout(connecting);
}

// One write at a time, in order (events must not overtake each other).
let writeChain = Promise.resolve();
function write(fn) {
  writeChain = writeChain.then(() => (S.connected ? withTimeout(fn()) : null)).catch((e) => console.warn("camera write:", e));
  return writeChain;
}
function sendState(extra = {}) {
  const c = S.calib;
  const cam = {
    state: S.step, reason: S.paused || null, w: S.W, h: S.H,
    lens: S.lens ? { label: S.lens.label, kind: S.lens.kind, zoom: S.zoom } : null,
    calib: c ? { id: S.calibN, toBoard: c.toBoard.map((v) => +v.toPrecision(8)), points: c.points.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })), elevation: Math.round(c.pose.elevation * 10) / 10, hfov: Math.round(c.pose.hfovDeg), boardPx: boardPx(c), bullErrMm: c.bullErrMm != null ? Math.round(c.bullErrMm * 10) / 10 : null, roi: S.detector?.roi || null } : null,
    check: S.check ? { worst: S.check.worst, items: S.check.items.map(({ id, level, value }) => ({ id, level, value })) } : null,
    procMs: S.detector ? Math.round(S.detector.procMs * 10) / 10 : null, fps: S.fps ? Math.round(S.fps) : null,
    ...extra,
  };
  return write(() => updateDoc(sessionRef, { cam }));
}
function sendEvent(ev) {
  return write(async () => {
    const f = pushEvent(S.events, S.evSeq, ev);
    S.events = f.events; S.evSeq = f.evSeq;
    await updateDoc(sessionRef, f);
  });
}
/** JPEG of the detector's region at ≤ 1024 px → temporary doc; returns the image id. */
function sendImage(kind) {
  const id = `${S.calibN}-${++S.imgCounter}${kind === "ref" ? "r" : ""}`;
  const roi = S.detector.roi, s = Math.min(1, CAM_CONFIG.sample.maxSide / Math.max(roi.x1 - roi.x0, roi.y1 - roi.y0));
  const c = document.createElement("canvas");
  c.width = Math.round((roi.x1 - roi.x0) * s); c.height = Math.round((roi.y1 - roi.y0) * s);
  c.getContext("2d").drawImage(video, roi.x0, roi.y0, roi.x1 - roi.x0, roi.y1 - roi.y0, 0, 0, c.width, c.height);
  write(async () => {
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", CAM_CONFIG.sample.quality));
    if (!blob) return;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    S.sentBytes.push(bytes.length);
    await setDoc(doc(db, "dart_video_sessions", tempImageDocId(code, id)), { code, img: Bytes.fromUint8Array(bytes), bytes: bytes.length, w: c.width, h: c.height, roi, scale: s, ts: Date.now() });
  });
  return id;
}
const wantImages = () => S.connected && S.tabletOn && S.step === "play";

// ── UI helpers ────────────────────────────────────────────────────────────────
function show(step) {
  S.step = step;
  for (const s of ["start", "calib", "check", "test", "play"]) $("step-" + s).hidden = s !== step;
  stage.hidden = step === "start";
  if (S.connected) sendState();
  drawOverlay();
}
function showBanner(text) { banner.textContent = text || ""; banner.hidden = !text; }
/** Where the picture really is inside the live view right now (CSS px, object-fit: contain) — never cached. */
function pictureBox() {
  const r = overlay.getBoundingClientRect(), k = Math.min(r.width / S.W, r.height / S.H);
  return { r, k, x: (r.width - S.W * k) / 2, y: (r.height - S.H * k) / 2 };
}
function stageToImage(e) {
  const b = pictureBox(), clamp = (v, max) => Math.min(max, Math.max(0, v));
  return { x: clamp((e.clientX - b.r.left - b.x) / b.k, S.W), y: clamp((e.clientY - b.r.top - b.y) / b.k, S.H) };
}
/** Sizes the live view from the space that is there (not from its own last size). Not under a finger: caught up in endDrag. */
function fitStage() {
  if (!S.W || S.drag >= 0) return;
  const cs = getComputedStyle(stage.parentElement);
  const maxW = stage.parentElement.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), maxH = window.innerHeight * 0.62;
  const k = Math.min(maxW / S.W, maxH / S.H);
  stage.style.width = `${S.W * k}px`; stage.style.height = `${S.H * k}px`;
  drawOverlay();
}
/**
 * Takes over the size of the frames the camera delivers now. The phone may
 * change it at any time (turned, lens, zoom). Same shape while calibrating →
 * points are scaled; other shape → points / calibration are void.
 * Returns true if the size had changed.
 */
function syncFrame() {
  const W = video.videoWidth, H = video.videoHeight;
  if (!W || (W === S.W && H === S.H)) return false;
  const k = W / S.W, same = Math.abs(H / S.H / k - 1) < 0.01;
  S.W = W; S.H = H; showCamInfo();
  if (S.step === "calib" && same) { S.taps = S.taps.map((p) => ({ x: p.x * k, y: p.y * k })); cancelDrag(); fitStage(); renderCalib(); }
  else pictureTurned();
  return true;
}
/** The picture no longer matches the points: set them again (calibration, check, test) or pause (play). */
function pictureTurned() {
  cancelDrag(); fitStage();
  if (S.step === "calib") { if (!S.switching) lensChanged("cam_gedreht"); }
  else if (S.step === "check" || S.step === "test") { checkRun++; startCalibration(); $("cam-lens-note").textContent = t("cam_gedreht"); }
  else if (S.step === "play" && !S.paused) { S.paused = "moved"; sendEvent({ type: "paused", reason: "moved", id: `${S.calibN}-p${Date.now() % 1e7}` }); sendState(); renderPlay(); }
}
function drawOverlay(marker = S.lastDart) {
  if (!S.W) return;
  const box = pictureBox(), dpr = Math.min(3, window.devicePixelRatio || 1);
  const cw = Math.round(box.r.width * dpr), ch = Math.round(box.r.height * dpr);
  if (!cw || !ch) return;
  if (overlay.width !== cw || overlay.height !== ch) { overlay.width = cw; overlay.height = ch; }
  const g = overlay.getContext("2d"), k = box.k; // CSS px per image px
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cw, ch);
  g.save(); g.setTransform(cw / box.r.width * k, 0, 0, ch / box.r.height * k, box.x * dpr, box.y * dpr);
  const lw = 1.5 / k;
  const c = S.step === "calib" ? (S.taps.length >= 4 ? calibrate(S.taps, S.W, S.H) : null) : S.calib;
  if (c) {
    g.strokeStyle = "rgba(79,209,197,.85)"; g.lineWidth = lw;
    for (const line of gridLines(c.toImg)) {
      g.beginPath(); line.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      if (line.length > 2) g.closePath();
      g.stroke();
    }
  }
  if (S.step === "calib") {
    S.taps.forEach((p, i) => {
      g.fillStyle = i === 4 ? "#f1c40f" : "#D4AF37"; g.strokeStyle = "#000"; g.lineWidth = lw;
      g.beginPath(); g.arc(p.x, p.y, 7 / k, 0, 7); g.fill(); g.stroke();
      g.fillStyle = "#000"; g.font = `${10 / k}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(i + 1), p.x, p.y);
    });
  }
  if (marker?.tipImg && S.step !== "calib") {
    g.strokeStyle = "#ff3b3b"; g.lineWidth = 2.5 / k;
    g.beginPath(); g.arc(marker.tipImg.x, marker.tipImg.y, 10 / k, 0, 7); g.stroke();
  }
  g.restore();
}

// ── Step 1: camera ────────────────────────────────────────────────────────────
function renderHints() {
  $("cam-setup-hints").innerHTML = t("cam_setup_hinweis").split("\n").map((l) => `<li>${l.replace(/^•\s*/, "")}</li>`).join("");
  $("cam-setup-pics").innerHTML = setupHelpHTML(t);
}
/** Shows a stream; true once it delivers frames. */
async function attachStream(stream) {
  S.stream = stream; video.srcObject = stream;
  await video.play().catch(() => {});
  for (let i = 0; i < 100 && !(video.videoWidth && video.readyState >= 2); i++) await new Promise((r) => setTimeout(r, 50));
  return !!video.videoWidth;
}
/** Opens a camera (id or default), restores the remembered lens / zoom, starts the calibration. */
async function useCamera(wanted) {
  S.stream?.getTracks().forEach((tr) => tr.stop()); // phones open only one camera at a time
  await openCamera(wanted.deviceId, attachStream);
  // names are only readable after the permission; iOS may give new ids → find the lens by its name
  S.cameras = backCameras(await navigator.mediaDevices.enumerateDevices?.().catch(() => []) || []);
  const current = () => { const s = track()?.getSettings?.() || {}, l = track()?.label; return S.cameras.find((c) => c.deviceId === s.deviceId) || S.cameras.find((c) => l && c.label === l) || null; };
  S.lens = current();
  const byName = wanted.label && S.lens?.label !== wanted.label && S.cameras.find((c) => c.label === wanted.label);
  if (byName && byName.deviceId !== wanted.deviceId) {
    S.stream.getTracks().forEach((tr) => tr.stop());
    await openCamera(byName.deviceId, attachStream);
    S.lens = current() || byName;
  }
  S.zoom = zoomRange(track())?.value ?? null;
  if (S.zoom != null && wanted.zoom && Math.abs(wanted.zoom - S.zoom) > 0.01) S.zoom = (await applyZoom(track(), wanted.zoom)) ?? S.zoom;
  S.W = video.videoWidth; S.H = video.videoHeight;
  S.trackSettings = track()?.getSettings?.() || {};
  showCamInfo();
}
const track = () => S.stream?.getVideoTracks()[0];
function showCamInfo() {
  $("cam-info").textContent = `${S.connected ? T("cam_verbunden", { code }) + " · " : ""}${T("cam_aufloesung", { w: S.W, h: S.H })}`;
}
const boardPx = (c) => { const d = ringDiameter(c.toImg); return { long: Math.round(d.major), short: Math.round(d.minor) }; };

// Lens / zoom: only offered in the calibration step — any change makes the
// homography invalid, so the points start again from zero.
function renderLens() {
  $("cam-lens").innerHTML = S.cameras.length > 1 ? S.cameras.map((c, i) => `<button class="cam-chip${c === S.lens ? " on" : ""}" data-i="${i}">${t("cam_lens_" + c.kind)}${c.n ? " " + c.n : ""}</button>`).join("") : "";
  const z = zoomRange(track());
  $("cam-zoom-row").hidden = !z;
  if (z) { Object.assign($("cam-zoom"), { min: z.min, max: z.max, step: z.step }); $("cam-zoom").value = S.zoom ?? z.value; $("cam-zoom-val").textContent = `${(+$("cam-zoom").value).toFixed(1)}×`; }
  $("cam-lens-row").hidden = S.cameras.length < 2 && !z;
}
function lensChanged(note = "cam_lens_neu") {
  if (S.taps.length) $("cam-lens-note").textContent = t(note);
  cancelDrag();
  S.taps = []; renderCalib();
}
/** One camera change at a time; points cannot be set meanwhile. */
async function whileSwitching(fn) {
  if (S.switching || S.step !== "calib") return;
  S.switching = true; lensChanged();
  try { await fn(); }
  catch (e) { console.warn("camera switch:", e?.name, e?.message); showBanner(t("kamera_fehler") + (e?.message || "")); }
  S.switching = false; S.taps = []; syncFrame();
  saveLens({ deviceId: S.lens?.deviceId || null, label: S.lens?.label || "", zoom: S.zoom });
  fitStage(); renderLens(); renderCalib(); sendState();
}
$("cam-lens").addEventListener("click", (e) => {
  const cam = S.cameras[e.target.closest("button")?.dataset.i];
  if (cam && cam !== S.lens) whileSwitching(async () => { showBanner(""); await useCamera({ deviceId: cam.deviceId, label: cam.label }); });
});
$("cam-zoom").addEventListener("input", () => { $("cam-zoom-val").textContent = `${(+$("cam-zoom").value).toFixed(1)}×`; });
$("cam-zoom").addEventListener("change", () => whileSwitching(async () => { S.zoom = (await applyZoom(track(), +$("cam-zoom").value)) ?? S.zoom; }));
// other frame size (phone turned, lens, zoom); while switching: caught up at the end of whileSwitching
video.addEventListener("resize", () => { if (S.step !== "start" && !S.switching) syncFrame(); });
// turned by 180° (or a browser that keeps the frame size): same size, other picture
screen.orientation?.addEventListener?.("change", () => { if (S.step !== "start" && !S.switching && !syncFrame()) pictureTurned(); });

async function startCamera() {
  $("btn-cam-start").disabled = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t("cam_nicht_unterstuetzt"));
    await useCamera(loadLens());
    requestWakeLock();
    startCalibration();
    if (!S.looping) { S.looping = true; loop(); }
  } catch (e) {
    console.warn("camera start:", e?.name, e?.message, e?.stack);
    $("btn-cam-start").disabled = false;
    showBanner(t("kamera_fehler") + e.message);
  }
}
let wakeLock = null;
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); S.wakeLock = !!wakeLock; }
  catch { S.wakeLock = false; }
  if (!S.wakeLock) $("cam-info").textContent += " · " + t("cam_wakelock_fehlt");
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && S.stream) requestWakeLock(); });

// ── Step 2: calibration ───────────────────────────────────────────────────────
const calibSvg = $("cam-calib-svg");
buildBoard(calibSvg);
function startCalibration() {
  S.taps = []; S.calib = null; S.detector = null; S.paused = null; S.lastDart = null; showBanner("");
  $("cam-lens-note").textContent = "";
  show("calib"); fitStage(); renderLens(); renderCalib();
}
function renderCalib() {
  const n = S.taps.length, cp = CAL_POINTS[Math.min(n, 4)];
  $("cam-calib-point").textContent = n >= 5 ? t("cam_kalib_alle") : T("cam_kalib_punkt", { n: n + 1, text: cp.check ? t("cam_kalib_bull") : T("cam_kalib_ring", { a: cp.a, b: cp.b }) });
  let g = calibSvg.querySelector("#cam-calib-marks");
  if (!g) { g = document.createElementNS("http://www.w3.org/2000/svg", "g"); g.id = "cam-calib-marks"; calibSvg.appendChild(g); }
  g.innerHTML = CAL_POINTS.map((p, i) => `<circle cx="${p.x}" cy="${p.y}" r="${i === n ? 16 : 9}" fill="${i < n ? "#4fd1c5" : i === n ? "#ff3b3b" : "rgba(255,255,255,.35)"}" stroke="#000" stroke-width="3"/>`).join("");
  $("btn-calib-done").disabled = n < 5 || S.switching;
  const c = n >= 4 && calibrate(S.taps, S.W, S.H), px = c && boardPx(c);
  $("cam-board-px").textContent = px ? T("cam_board_px", px) : "";
  $("cam-board-px").classList.toggle("cam-warn", !!px && px.short < CAM_CONFIG.setup.shortYellowPx);
  drawOverlay();
}
/**
 * While the finger is down: 4× magnifier around the stored point and a
 * crosshair at the raw finger position. The crosshair does not use the image
 * mapping, so any mapping error shows at once as dot ≠ crosshair.
 */
const cross = $("cam-cross");
function showFinger(e, p) {
  const { r, k, x, y } = pictureBox(), z = 4, half = 70 / (z * k); // image px shown left/right of the point
  cross.hidden = loupe.hidden = false;
  cross.style.left = `${e.clientX - r.left}px`; cross.style.top = `${e.clientY - r.top}px`;
  const lx = x + p.x * k, ly = y + p.y * k;
  loupe.style.left = `${Math.min(r.width - 140, Math.max(0, lx - 70))}px`;
  loupe.style.top = `${ly > 170 ? ly - 160 : ly + 30}px`;
  const g = loupe.getContext("2d");
  g.clearRect(0, 0, 140, 140);
  g.drawImage(video, p.x - half, p.y - half, 2 * half, 2 * half, 0, 0, 140, 140);
  g.strokeStyle = "#ff3b3b"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(70, 0); g.lineTo(70, 140); g.moveTo(0, 70); g.lineTo(140, 70); g.stroke();
}
function cancelDrag() { S.drag = -1; S.dragId = null; cross.hidden = loupe.hidden = true; }
overlay.addEventListener("pointerdown", (e) => {
  if (S.step !== "calib" || S.switching) return;
  e.preventDefault();
  if (S.drag >= 0) return; // second finger
  syncFrame();
  overlay.setPointerCapture?.(e.pointerId);
  const p = stageToImage(e), { k } = pictureBox();
  S.drag = S.taps.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) * k < 28);
  if (S.drag < 0 && S.taps.length < 5) S.drag = S.taps.push(p) - 1;
  if (S.drag >= 0) { S.dragId = e.pointerId; S.taps[S.drag] = p; showFinger(e, p); }
  renderCalib();
});
overlay.addEventListener("pointermove", (e) => {
  if (S.step !== "calib" || S.drag < 0 || e.pointerId !== S.dragId) return;
  const p = S.taps[S.drag] = stageToImage(e);
  showFinger(e, p); renderCalib();
});
const endDrag = (e) => { if (S.drag >= 0 && e.pointerId === S.dragId) { cancelDrag(); fitStage(); renderCalib(); } };
overlay.addEventListener("pointerup", endDrag);
overlay.addEventListener("pointercancel", endDrag);
$("btn-calib-reset").addEventListener("click", () => { S.taps = []; renderCalib(); });
$("btn-calib-done").addEventListener("click", () => finishCalibration(S.taps));

/** Also the test entry point: window.__cam.finishCalibration(points). */
function finishCalibration(points) {
  const c = S.switching ? null : calibrate(points, S.W, S.H);
  if (!c) return;
  S.calib = c; S.calibN++;
  S.detector = new DartDetector(c);
  S.detector.setEmptyCrop(grabCrop(), performance.now());
  S.paused = null; S.lastDart = null;
  runCheck();
}
S.finishCalibration = finishCalibration;

// ── Frames ────────────────────────────────────────────────────────────────────
const procCanvas = document.createElement("canvas");
function grabCrop() {
  const d = S.detector, { w, h } = d.procSize, r = d.roi;
  if (procCanvas.width !== w || procCanvas.height !== h) { procCanvas.width = w; procCanvas.height = h; }
  const g = procCanvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(video, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}
const fullCanvas = document.createElement("canvas");
/** Whole frame for the setup check, at most frameMaxSide (a 4K frame = 33 MB). */
function grabFull() {
  const k = Math.min(1, CAM_CONFIG.setup.frameMaxSide / Math.max(S.W, S.H)), w = Math.round(S.W * k), h = Math.round(S.H * k);
  fullCanvas.width = w; fullCanvas.height = h;
  const g = fullCanvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(video, 0, 0, w, h);
  return g.getImageData(0, 0, w, h);
}

// ── Step 3: setup check ───────────────────────────────────────────────────────
let checkRun = 0;
async function runCheck() {
  if (staleCalib()) return;
  const run = ++checkRun;
  show("check");
  S.check = null; S.checkOk = false;
  $("cam-lights").innerHTML = "";
  $("btn-play").disabled = true; $("btn-test-round").disabled = true;
  const secs = Number(window.__camCheckSeconds) || CAM_CONFIG.setup.checkSeconds;
  const frames = [], t0 = performance.now();
  let frameCount = 0;
  const countFrames = () => { frameCount++; if (performance.now() - t0 < secs * 1000 && video.requestVideoFrameCallback) video.requestVideoFrameCallback(countFrames); };
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(countFrames);
  for (let i = 0; i <= 3; i++) {
    $("cam-check-status").textContent = T("cam_pruefung_laeuft", { s: Math.max(0, Math.round(secs - (performance.now() - t0) / 1000)) });
    frames.push(grabFull());
    if (i < 3) await new Promise((r) => setTimeout(r, secs * 1000 / 3));
    if (run !== checkRun) return;
  }
  const elapsed = (performance.now() - t0) / 1000;
  S.fps = video.requestVideoFrameCallback ? frameCount / elapsed : (S.trackSettings?.frameRate || null);
  S.check = setupCheck(S.calib, frames, { procMs: S.detector.procMs || measureProc(), fps: S.fps });
  // the empty reference = the board as it was during the check
  S.detector.setEmptyCrop(grabCrop(), performance.now());
  renderCheck();
  sendState();
}
function measureProc() {
  const t0 = performance.now();
  for (let i = 0; i < 3; i++) S.detector.processCrop(grabCrop(), performance.now());
  return (performance.now() - t0) / 3;
}
function renderCheck() {
  const c = S.check;
  $("cam-check-status").textContent = "";
  $("cam-lights").innerHTML = c.items.map((i) => `<li class="${i.level}" data-id="${i.id}"><span class="dot"></span><span>${t("cam_crit_" + i.id)}</span><span class="val">${i.value}</span>${i.hint ? `<span class="hint">${t(i.hint)}</span>` : ""}</li>`).join("");
  updateVerdict();
}
function updateVerdict() {
  const c = S.check;
  if (!c) return;
  const list = $("chk-flight").checked && $("chk-charge").checked;
  S.checkOk = c.canPlay && list;
  $("btn-play").disabled = !S.checkOk;
  $("btn-test-round").disabled = !c.canPlay;
  $("cam-check-verdict").textContent = !c.canPlay ? t("cam_rot_hinweis") : !list ? t("cam_checkliste_hinweis") : c.worst === "yellow" ? t("cam_gelb_hinweis") : t("cam_alles_gruen");
}
$("chk-flight").addEventListener("change", updateVerdict);
$("chk-charge").addEventListener("change", updateVerdict);
navigator.getBattery?.().then((b) => {
  const upd = () => { $("cam-battery").textContent = b.charging ? t("cam_akku_laedt") : t("cam_akku_laedt_nicht"); if (b.charging) { $("chk-charge").checked = true; updateVerdict(); } };
  upd(); b.addEventListener("chargingchange", upd);
}).catch(() => {});
$("btn-check-again").addEventListener("click", runCheck);
$("btn-check-recalib").addEventListener("click", startCalibration);
$("btn-test-round").addEventListener("click", startTest);
$("btn-play").addEventListener("click", startPlay);
$("btn-test-back").addEventListener("click", () => { show("check"); renderCheck(); });
$("btn-test-play").addEventListener("click", startPlay);

// ── Test round (phone only, not saved) ────────────────────────────────────────
const testSvg = $("cam-test-svg");
buildBoard(testSvg);
function startTest() {
  S.testDarts = [];
  S.detector.setEmptyCrop(grabCrop(), performance.now());
  show("test"); renderTest();
}
function renderTest() {
  const g = testSvg.querySelector("#cam-test-svg-hits");
  g.innerHTML = S.testDarts.map((d) => `<circle cx="${d.svgX}" cy="${d.svgY}" r="7" fill="none" stroke="#4fd1c5" stroke-width="3"/>${d.actual ? `<circle cx="${d.actual.x}" cy="${d.actual.y}" r="5" fill="#ff3b3b"/>` : ""}`).join("");
  $("cam-test-list").innerHTML = S.testDarts.map((d, i) => `<li>${d.label} <span class="cam-small">${Math.round(d.conf * 100)} %</span>${d.verdict ? ` → ${d.verdict === "ok" ? "✓" : "✗ " + d.actual.label}` : ` <button data-i="${i}">${t("cam_test_stimmt")}</button>`}</li>`).join("");
  $("cam-test-list").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { S.testDarts[+b.dataset.i].verdict = "ok"; renderTest(); }));
  const done = S.testDarts.filter((d) => d.verdict);
  $("cam-test-result").textContent = done.length ? T("cam_test_ergebnis", { n: done.filter((d) => d.verdict === "ok").length, m: done.length }) + (S.testDarts.length >= 3 ? " · " + t("cam_test_ziehen") : "") : "";
}
testSvg.addEventListener("pointerup", (e) => {
  const d = S.testDarts.find((x) => !x.verdict);
  if (!d) return;
  const pt = testSvg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
  const p = pt.matrixTransform(testSvg.getScreenCTM().inverse());
  const hit = hitFromXY(p.x, p.y) || { label: "Miss" };
  d.actual = { x: p.x, y: p.y, label: hit.label };
  d.verdict = hit.label === d.label ? "ok" : "bad";
  renderTest();
});

// ── Step 4: play ──────────────────────────────────────────────────────────────
/** Frame size changed since the calibration (phone turned while playing): only a new calibration helps. */
function staleCalib() {
  if (S.calib?.frameW === S.W && S.calib.frameH === S.H) return false;
  startCalibration(); $("cam-lens-note").textContent = t("cam_gedreht");
  return true;
}
function startPlay() {
  if (staleCalib()) return;
  S.detector.setEmptyCrop(grabCrop(), performance.now());
  S.paused = null; showBanner("");
  show("play");
  S.lastImgId = wantImages() ? sendImage("ref") : null;
  sendEvent({ type: "resumed", id: `${S.calibN}-start`, imgId: S.lastImgId });
  renderPlay();
}
function renderPlay() {
  if (S.step !== "play") return;
  const d = S.detector;
  $("cam-play-status").textContent = S.paused ? t("cam_pause_" + S.paused) : d?.darts ? T("cam_status_darts", { n: d.darts }) : t("cam_status_bereit");
  $("cam-play-last").textContent = S.lastDart ? T("cam_letzter", { label: S.lastDart.label, conf: Math.round(S.lastDart.conf * 100) }) : "";
  $("cam-play-tablet").textContent = S.connected ? (S.tabletOn ? t("cam_tablet_an") : t("cam_tablet_aus")) : "";
  const avg = S.sentBytes.length ? Math.round(S.sentBytes.reduce((a, b) => a + b, 0) / S.sentBytes.length / 1024) : null;
  $("cam-play-perf").textContent = `${d ? Math.round(d.procMs) + " ms/Bild" : ""}${d?.lastDriftMm != null ? ` · Drift ${d.lastDriftMm.toFixed(1)} mm` : ""}${avg ? ` · Ø ${avg} KB/Bild` : ""}`;
  showBanner(S.paused ? t("cam_pause_" + S.paused) : "");
}
$("btn-board-empty").addEventListener("click", () => {
  if (!S.detector) return;
  const wasPaused = S.paused === "light";
  S.detector.setEmptyCrop(grabCrop(), performance.now());
  if (S.paused === "light" || !S.paused) S.paused = null;
  S.lastImgId = wantImages() ? sendImage("ref") : null;
  sendEvent({ type: wasPaused ? "resumed" : "takeout", id: `${S.calibN}-e${Date.now() % 1e7}`, imgId: S.lastImgId, manual: true });
  sendState(); renderPlay();
});
$("btn-play-recalib").addEventListener("click", startCalibration);
$("btn-play-check").addEventListener("click", runCheck);

/** Tablet entered a dart the camera did not suggest: capture this frame as its image. */
async function handleFrameRequest(req) {
  if (S.step !== "play" || !S.detector) return;
  for (let i = 0; i < 25 && S.detector.stable < S.detector.cfg.stableFrames; i++) await new Promise((r) => setTimeout(r, 100));
  const crop = grabCrop();
  S.detector.acceptCrop(crop);
  const imgId = wantImages() ? sendImage("dart") : null;
  sendEvent({ type: "frame", id: req.id, reqId: req.id, imgId, beforeId: S.lastImgId });
  if (imgId) S.lastImgId = imgId;
}

// ── Detection loop ────────────────────────────────────────────────────────────
let lastTick = 0;
function loop() {
  const step = () => {
    const now = performance.now();
    if (now - lastTick >= 80) { lastTick = now; tick(now); }
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(step); else setTimeout(step, 40);
  };
  step();
}
function tick(now) {
  if (S.step !== "start" && !S.switching && syncFrame()) return;
  if (!S.detector || !["play", "test", "check"].includes(S.step) || !video.videoWidth) return;
  if (S.calib.frameW !== S.W || S.calib.frameH !== S.H) return; // paused until recalibrated
  if (S.step === "check") { S.detector.processCrop(grabCrop(), now); return; }
  for (const ev of S.detector.processCrop(grabCrop(), now)) handleDetectorEvent(ev);
}
function handleDetectorEvent(ev) {
  if (S.step === "test") {
    if (ev.type === "dart" && S.testDarts.length < 3) { S.testDarts.push(ev); S.lastDart = ev; renderTest(); drawOverlay(); }
    if (ev.type === "takeout" && S.testDarts.length) { S.testDarts = []; renderTest(); }
    return;
  }
  if (ev.type === "dart") {
    const id = `${S.calibN}-d${++S.imgCounter}`;
    const imgId = wantImages() ? sendImage("dart") : null;
    const { type, ...dart } = ev;
    sendEvent({ type, id, imgId, beforeId: S.lastImgId, ...dart });
    if (imgId) S.lastImgId = imgId;
    S.lastDart = ev; drawOverlay();
  } else if (ev.type === "takeout") {
    S.lastImgId = wantImages() ? sendImage("ref") : null;
    sendEvent({ type: "takeout", id: `${S.calibN}-t${Date.now() % 1e7}`, imgId: S.lastImgId });
    S.lastDart = null; drawOverlay();
  } else if (ev.type === "paused") {
    S.paused = ev.reason;
    sendEvent({ type: "paused", reason: ev.reason, id: `${S.calibN}-p${Date.now() % 1e7}` });
    sendState();
  } else if (ev.type === "rebase") {
    S.lastImgId = wantImages() ? sendImage("ref") : null;
  }
  renderPlay();
}
setInterval(() => { if (S.step === "play" && S.connected) sendState(); }, 30000);
window.addEventListener("resize", fitStage);
if (window.ResizeObserver) new ResizeObserver(fitStage).observe($("cam-remote")); // width change without a window resize

// ── Start ─────────────────────────────────────────────────────────────────────
renderHints();
if (validCode) {
  $("btn-cam-start").disabled = false;
  $("btn-cam-start").addEventListener("click", startCamera);
  connect().catch((e) => { console.warn("camera session:", e); $("cam-info").textContent = e.gone ? e.message : t("vr_verbindung_fehler") + e.message; });
} else {
  $("cam-info").textContent = t("vr_kein_code");
}
