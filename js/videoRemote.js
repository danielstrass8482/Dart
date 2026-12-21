/**
 * videoRemote.js — the phone recorder (record.html?vidsession=<code>).
 *
 * Records a short throw clip and hands it to the tablet: upload to Storage
 * dart_video_sessions/<code>.<mp4|webm>, then set the session doc to "ready".
 * The camera works without any network; Firebase is only needed to connect
 * and send, so a slow sign-in or reCAPTCHA never blocks the screen.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
import { getFirestore, doc, getDoc, updateDoc } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";
import { getAuth, signInAnonymously, setPersistence, inMemoryPersistence } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
import { getStorage, ref, uploadBytes } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-storage.js";
import { initializeAppCheck, ReCaptchaV3Provider } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app-check.js";
import { t, applyTranslations, SUPPORTED_LANGS } from "./i18n.js?v=3";
import { pickRecorderMime, videoFormat, videoPath, SESSION_CODE_RE } from "./videoSession.js";

const MAX_SECONDS = 10;
const NET_TIMEOUT_MS = Number(window.__vrTimeoutMs) || 90000; // override = tests

if (!localStorage.getItem("dart_lang")) {
  const browser = navigator.language.split("-")[0];
  localStorage.setItem("dart_lang", SUPPORTED_LANGS.some(l => l.code === browser) ? browser : "en");
}
document.documentElement.lang = localStorage.getItem("dart_lang");
applyTranslations();

const $ = id => document.getElementById(id);
const recordBtn = $("btn-vr-record"), stopBtn = $("btn-vr-stop"), sendBtn = $("btn-vr-send");
const preview = $("vr-preview"), status = $("vr-status"), info = $("vr-game-info");
const code = (new URLSearchParams(location.search).get("vidsession") || "").toUpperCase();
const validCode = SESSION_CODE_RE.test(code);

let db, auth, storage;
let connecting = null;
let blob = null, recorder = null, busy = false;

const withTimeout = (promise) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(t("vr_timeout"))), NET_TIMEOUT_MS);
  promise.then(resolve, reject).finally(() => clearTimeout(timer));
});

function initFirebase() {
  if (db) return;
  const app = initializeApp(window.FIREBASE_CONFIG);
  if (window.FIREBASE_APP_CHECK_RECAPTCHA_KEY) {
    try { initializeAppCheck(app, { provider: new ReCaptchaV3Provider(window.FIREBASE_APP_CHECK_RECAPTCHA_KEY), isTokenAutoRefreshEnabled: true }); }
    catch (e) { console.warn("App Check:", e.message); }
  }
  db = getFirestore(app); auth = getAuth(app); storage = getStorage(app);
}

/**
 * Signs in (an existing login of this browser is reused; otherwise a guest
 * that is NOT persisted, so opening the app on this phone later is unchanged)
 * and marks the session as connected. Retried by "send" after a failure.
 */
function connect() {
  connecting ||= (async () => {
    initFirebase();
    await auth.authStateReady();
    if (!auth.currentUser) {
      await setPersistence(auth, inMemoryPersistence);
      await signInAnonymously(auth);
    }
    const session = doc(db, "dart_video_sessions", code);
    // Join: the first update writes this device's uid as peerUid (rules allow it
    // only while empty, with the right code, not expired). Unknown/foreign/expired → denied.
    try { await updateDoc(session, { peerUid: auth.currentUser.uid, status: "connected" }); }
    catch (e) { throw Object.assign(new Error(t("vr_session_unbekannt")), { gone: ["permission-denied", "not-found"].includes(e.code) }); }
    info.textContent = t("tablet_wartet").replace("{code}", code);
  })().catch(e => { connecting = null; throw e; });
  return withTimeout(connecting);
}

function showConnectError(e) {
  console.warn("video session:", e);
  info.textContent = e.gone ? e.message : t("vr_verbindung_fehler") + e.message;
}

async function startRecording() {
  if (busy) return;
  busy = true;
  let stream = null;
  try {
    if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) throw new Error(t("vr_nicht_unterstuetzt"));
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    blob = null;
    preview.removeAttribute("src"); preview.controls = false;
    preview.srcObject = stream; preview.style.display = "";
    preview.play()?.catch(() => {});
    const mime = pickRecorderMime();
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    let left = MAX_SECONDS, timer = null;
    const tick = () => {
      status.textContent = `${t("aufnahme_laeuft")} (${left}s)`;
      stopBtn.textContent = `■ STOP (${left}s)`;
    };
    const stop = () => { if (recorder.state === "recording") recorder.stop(); };
    recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(timer);
      stream.getTracks().forEach(tk => tk.stop());
      blob = new Blob(chunks, { type: videoFormat(recorder.mimeType || chunks[0]?.type || mime).type });
      preview.srcObject = null; preview.src = URL.createObjectURL(blob); preview.controls = true;
      stopBtn.style.display = "none"; recordBtn.style.display = ""; recordBtn.textContent = t("aufnahme_neu");
      sendBtn.style.display = ""; sendBtn.disabled = false; sendBtn.textContent = t("an_tablet_senden");
      status.textContent = t("aufnahme_vorschau");
      busy = false;
    };
    recorder.start();
    recordBtn.style.display = "none"; sendBtn.style.display = "none"; stopBtn.style.display = "";
    stopBtn.onclick = stop;
    tick();
    timer = setInterval(() => { left--; tick(); if (left <= 0) stop(); }, 1000);
  } catch (e) {
    stream?.getTracks().forEach(tk => tk.stop());
    status.textContent = t("kamera_fehler") + e.message;
    busy = false;
  }
}

async function send() {
  if (!blob || busy) return;
  busy = true;
  sendBtn.disabled = true; recordBtn.disabled = true;
  sendBtn.textContent = t("wird_hochgeladen"); status.textContent = t("upload_laeuft");
  try {
    await connect();
    const { type, ext } = videoFormat(blob.type);
    const session = doc(db, "dart_video_sessions", code);
    // Cancelled on the tablet meanwhile: don't leave an orphaned clip in Storage.
    // (rules: a deleted session reads as permission-denied)
    const stillThere = await withTimeout(getDoc(session)).then((d) => d.exists(), (e) => (["permission-denied", "not-found"].includes(e.code) ? false : Promise.reject(e)));
    if (!stillThere) throw new Error(t("vr_session_unbekannt"));
    const path = videoPath((await withTimeout(getDoc(session))).data().ownerUid, code, ext); // the tablet owner's folder
    await withTimeout(uploadBytes(ref(storage, path), blob, { contentType: type }));
    await withTimeout(updateDoc(session, { status: "ready", videoPath: path }));
    status.textContent = t("upload_fertig"); sendBtn.textContent = t("video_gesendet");
    recordBtn.style.display = "none";
  } catch (e) {
    console.warn("video upload:", e);
    status.textContent = t("fehler_prefix") + e.message;
    sendBtn.disabled = false; recordBtn.disabled = false; sendBtn.textContent = t("an_tablet_senden");
  }
  busy = false;
}

if (validCode) {
  recordBtn.disabled = false;
  recordBtn.addEventListener("click", startRecording);
  sendBtn.addEventListener("click", send);
  connect().catch(showConnectError);
} else {
  info.textContent = t("vr_kein_code");
}
