/**
 * camLens.js — which back camera and zoom the phone page uses (camera.html).
 *
 * Browsers differ: iOS Safari lists every lens under a (localized) name
 * ("Back Camera", "Back Telephoto Camera", "Back Ultra Wide Camera", plus
 * combined "Dual/Triple" cameras that switch lenses on their own); Android
 * Chrome lists "camera2 0, facing back" style names or only one camera, but
 * often offers the `zoom` constraint. Labels are empty until the user has
 * allowed the camera. Everything here is optional: no list, no zoom → the
 * default back camera as before.
 */
import { CAM_CONFIG } from "./camVision.js";

const KEY = "dart_cam_lens";
const ORDER = { main: 0, tele: 1, back: 2, ultra: 3, auto: 4 };

/** main | tele | ultra | auto (combined camera, may switch lenses) | back (unknown back camera) | front | other. */
export function lensKind(label = "") {
  const l = label.toLowerCase();
  if (/desk ?view|schreibtisch/.test(l)) return "other";
  if (/front|user|vorder|selfie|facetime/.test(l) && !/back|rück/.test(l)) return "front";
  if (/ultra/.test(l)) return "ultra";
  if (/tele/.test(l)) return "tele";
  if (/dual|triple|dreifach|quad/.test(l)) return "auto";
  if (/facing back|environment/.test(l)) return "back"; // Android: number only, lens unknown
  if (/^(back camera|rückkamera|rückseitige kamera|back wide( angle)? camera)$/.test(l.trim())) return "main";
  return /back|rear|rück|hinten/.test(l) ? "back" : "other";
}

/** Selectable back cameras [{deviceId, label, kind, n}], main first; n numbers cameras of the same kind (0 = only one). */
export function backCameras(devices) {
  const cams = devices.filter((d) => d.kind === "videoinput" && d.deviceId).map((d) => ({ deviceId: d.deviceId, label: d.label || "", kind: lensKind(d.label) }));
  let list = cams.filter((c) => !["front", "other"].includes(c.kind));
  if (!list.length) list = cams.filter((c) => c.kind === "other" && c.label).map((c) => ({ ...c, kind: "back" })); // unknown naming: offer all but the front camera
  list.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]); // stable: order of the browser within a kind
  for (const c of list) { const same = list.filter((o) => o.kind === c.kind); c.n = same.length > 1 ? same.indexOf(c) + 1 : 0; }
  return list;
}

export function loadLens() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
export function saveLens(lens) { try { localStorage.setItem(KEY, JSON.stringify(lens)); } catch { /* private mode: not remembered */ } }

/** Zoom range of a track or null: {min, max, step, value}. */
export function zoomRange(track) {
  const z = track?.getCapabilities?.()?.zoom;
  if (!z || !(z.max > z.min)) return null;
  return { min: z.min, max: z.max, step: z.step || 0.1, value: track.getSettings?.().zoom ?? Math.max(1, z.min) };
}
/** Sets the zoom (clamped); returns the value in effect, null if the browser refused. */
export async function applyZoom(track, value) {
  const r = zoomRange(track);
  if (!r) return null;
  const v = Math.min(r.max, Math.max(r.min, value));
  try { await track.applyConstraints({ advanced: [{ zoom: v }] }); } catch (e) { console.warn("zoom:", e?.name, e?.message); return null; }
  return track.getSettings?.().zoom ?? v;
}

/**
 * Opens the camera with the best resolution it delivers: `attach(stream)` must
 * show it and resolve to true once frames arrive. Tries 4K → 1080p → 720p
 * (some phones refuse 4K, deliver no frames or only a few per second), a
 * remembered camera that is gone falls back to the default back camera.
 */
export async function openCamera(deviceId, attach) {
  let lastError = null;
  for (const id of deviceId ? [deviceId, null] : [null]) {
    for (const [i, size] of CAM_CONFIG.request.entries()) {
      let stream = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: "environment" } }), width: { ideal: size.width }, height: { ideal: size.height }, frameRate: { ideal: 30 } } });
        const fps = stream.getVideoTracks()[0]?.getSettings?.().frameRate;
        const last = i === CAM_CONFIG.request.length - 1;
        if ((!fps || fps >= CAM_CONFIG.setup.fpsYellow || last) && await attach(stream)) return stream;
        lastError = new Error("no frames");
      } catch (e) {
        lastError = e;
        if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw e;
      }
      stream?.getTracks().forEach((tr) => tr.stop());
      if (id && ["OverconstrainedError", "NotFoundError"].includes(lastError?.name)) break; // that camera does not exist (any more)
    }
  }
  throw lastError;
}
