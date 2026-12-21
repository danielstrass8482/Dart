/**
 * camSession.js — protocol shared by the tablet (js/camera.js) and the phone
 * camera page (camera.html, js/cameraRemote.js) of camera autoscoring.
 *
 * One Firestore doc dart_video_sessions/<code> (same collection as "Record with phone";
 * 20-char random code; access only for ownerUid = tablet and peerUid = the phone that
 * joined first, see firestore.rules):
 *   tablet → { kind:"camera", code, ts, status:"waiting", sessionId, ownerUid, peerUid:null, createdAt,
 *              frameReq:{seq,id}, tablet:{on, inGame} }
 *   phone  → { peerUid (once, = its uid), status:"connected", cameraId, appVersion,
 *              cam:{state, reason, w, h, calib, check, procMs, fps, drift},
 *              events:[…last EVENTS_KEPT], evSeq }
 * Event = {seq, type:"dart"|"takeout"|"frame"|"paused"|"resumed", id, ts,
 *          imgId?, beforeId?, …dart fields}; consumers process seq > last seen
 * (a snapshot listener may skip intermediate versions, the list may not).
 *
 * Images travel as separate temporary docs dart_video_sessions/<code>_i_<id>
 * = {img: Bytes (JPEG), w, h, roi, ts} — Firestore, so no Storage CORS and no
 * owner rule is needed on the phone (which may be signed in as a guest); same
 * access check via the session doc. The
 * tablet (signed in as the owner) copies them to Storage
 * dart_camera_samples/<uid>/<sessionId>/<id>.jpg and deletes the temp doc.
 */
import { newSessionCode, SESSION_CODE_RE } from "./videoSession.js";
const PUBLIC_APP_URL = "https://play.darttrainer.app/";
export const EVENTS_KEPT = 16;
export const CODE_RE = SESSION_CODE_RE;

/** Link the phone opens: camera.html next to the running app's index page. */
export function cameraURL(code, { href = location.href, native = !!window.Capacitor?.isNativePlatform?.() } = {}) {
  const url = new URL("camera.html", native ? PUBLIC_APP_URL : href);
  url.searchParams.set("camsession", code);
  return url.href;
}

export const newCode = newSessionCode;

export const tempImageDocId = (code, id) => `${code}_i_${id}`;
export const sampleImagePath = (uid, sessionId, id) => `dart_camera_samples/${uid}/${sessionId}/${id}.jpg`;

/** Appends an event (keeps the last EVENTS_KEPT); returns the new fields for updateDoc. */
export function pushEvent(events, evSeq, ev) {
  const seq = evSeq + 1;
  return { events: [...(events || []), { ...ev, seq, ts: Date.now() }].slice(-EVENTS_KEPT), evSeq: seq };
}

let _version = null;
/** Deployed app version = SW_VERSION in sw.js (sample metadata); null where there is no sw.js (Android app). */
export function appVersion() {
  _version ||= fetch(new URL("sw.js", location.href), { cache: "no-cache" })
    .then((r) => (r.ok ? r.text() : "")).then((t) => t.match(/SW_VERSION = "([^"]+)"/)?.[1] || null).catch(() => null);
  return _version;
}
