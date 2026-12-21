/**
 * videoSession.js — helpers shared by the tablet (host, js/app.js) and the
 * phone recorder (record.html, js/videoRemote.js) of "Record with phone".
 */

/** Used where the app has no web address of its own (Capacitor: https://localhost). */
const PUBLIC_APP_URL = "https://play.darttrainer.app/";

/** Link the phone opens: record.html next to the running app's index page. */
export function recorderURL(code, { href = location.href, native = !!window.Capacitor?.isNativePlatform?.() } = {}) {
  const url = new URL("record.html", native ? PUBLIC_APP_URL : href);
  url.searchParams.set("vidsession", code);
  return url.href;
}

// MP4/H.264 first: every tablet (incl. iPad) plays it, and it is the only
// format older iOS Safari records. WebM for browsers that can't record MP4.
const MIME_CANDIDATES = ["video/mp4;codecs=avc1", "video/webm;codecs=vp8", "video/webm", "video/mp4"];

/** First recordable type, or "" = let MediaRecorder choose. */
export function pickRecorderMime() {
  return MIME_CANDIDATES.find(m => window.MediaRecorder?.isTypeSupported?.(m)) || "";
}

/** "video/mp4;codecs=…" → { type: "video/mp4", ext: "mp4" } */
export function videoFormat(mime) {
  return /mp4/i.test(mime || "") ? { type: "video/mp4", ext: "mp4" } : { type: "video/webm", ext: "webm" };
}

/** Session code: 20 random characters (A-Z, 2-9; ~100 bit) — it is the Firestore doc id, so it must be unguessable. */
export function newSessionCode() {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", a = new Uint8Array(20);
  crypto.getRandomValues(a);
  return [...a].map((v) => abc[v % abc.length]).join("");
}
export const SESSION_CODE_RE = /^[A-Z0-9]{16,40}$/;

/** Storage path of a clip: inside the tablet owner's folder (storage.rules: only the owner reads/deletes). */
export const videoPath = (ownerUid, code, ext) => `dart_video_sessions/${ownerUid}/${code}.${ext}`;

/** True if `path` is the recording of exactly this session. */
export const isSessionVideoPath = (ownerUid, code, path) => path === videoPath(ownerUid, code, "mp4") || path === videoPath(ownerUid, code, "webm");
